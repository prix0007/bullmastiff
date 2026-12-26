import{ae as ds,af as cs,A as o,ag as ps,g as A,ah as hs,q as I,Q as V,ai as Ye,U as Ce,n as R,r as d,i as te,W as _e,X as us,b,Z as fs,aj as Bt,ak as Ne,d as T,V as S,c as f,a1 as v,a9 as it,e as r,al as Mt,Y as $,t as W,am as F,an as U,ao as we,o as ms,ap as bs,N as Y,O as L,aq as k,ar as Te,as as at,a2 as Be,at as gs,au as vs,av as Ht,aw as $e,ax as ys,ay as X,az as rt,aA as nt,u as ws,_ as Ut,y as $s,z as xs,a3 as C,aB as ot,aC as lt,a0 as ks,a6 as dt,aD as K,a5 as Ss,aE as _s,aF as ct,aG as Es,aH as Cs,aI as As,aJ as js,aK as Ds,a7 as Ts,a8 as me,R as Re,aL as Rs,aM as Gt,aN as Vt,w as fe}from"./app.js";import{s as Me,c as He,a as pt,o as ht,S as ut,b as ft,d as mt,w as bt,f as qs,e as Fs}from"./save-file.js";import{i as ne,p as Ps}from"./href.js";import{S as Wt}from"./stage-element.js";import"./hud-busy-button.js";import"./hud-ai-needed.js";import"./chunk.PTZ4QHVK.js";const Os=ds(class extends cs{constructor(){super(...arguments),this.key=o}render(e,t){return this.key=e,t}update(e,[t,s]){return t!==this.key&&(ps(e),this.key=t),s}}),gt=()=>({running:!1,total:0,current:0,done:0,failed:[],cancelled:!1,cancelling:!1}),Ls=e=>e instanceof A&&(e.status===409||e.status===429);function vt(e){return e.running?e.cancelling?"Cancelling after this build…":`Rebuilding ${Math.max(1,e.current)} of ${e.total}`:e.total?e.cancelled?`Stopped: rebuilt ${e.done} of ${e.total}`:`Rebuilt ${e.done} of ${e.total}${e.failed.length?` · ${e.failed.length} failed`:""}`:""}class zs{constructor(t){this.deps=t,this.state=gt(),this.stop=!1}set(t){this.state={...this.state,...t},this.deps.onChange?.(this.state)}cancel(){this.state.running&&(this.stop=!0,this.set({cancelling:!0}))}async start(t){if(this.state.running)return this.state;this.stop=!1,this.state={...gt(),running:!0,total:t.length},this.deps.onChange?.(this.state);const s=this.deps.retryMs??1500,i=this.deps.maxTries??40;for(let a=0;a<t.length&&!this.stop;a++){const n=t[a];this.set({current:a+1});let l=null,c="";for(let y=0;y<i&&!this.stop;y++)try{l=await this.deps.rebuild(n);break}catch(m){if(Ls(m)&&y<i-1){await new Promise(w=>setTimeout(w,s));continue}c=m instanceof Error?m.message:String(m);break}if(!l){(!this.stop||c)&&this.set({failed:[...this.state.failed,{id:n,error:c||"this resume stayed busy; try it on its own"}]});continue}const h=await this.deps.wait(l.run_id).catch(y=>({status:"failed",error:y instanceof Error?y.message:String(y)}));if(h.status==="gone")break;h.status==="done"?this.set({done:this.state.done+1}):this.set({failed:[...this.state.failed,{id:n,error:h.error||"the build failed"}]})}return this.set({running:!1,cancelling:!1,cancelled:this.stop}),this.state}}const Is={...hs,archived:"Archived"},yt=e=>e>=95?"ok":e>=80?"mid":"low",G=e=>Is[e]??e,J=e=>e==null||Number.isNaN(e)?"--":`${Number(e).toFixed(1)}%`,qe=e=>{const t=Math.max(0,Math.round(e/1e3));return t<60?`${t}s`:`${Math.floor(t/60)}m ${String(t%60).padStart(2,"0")}s`},Ns=e=>e.replace(/\+/g,"plus").replace(/[^A-Za-z0-9]+/g,"-").replace(/^-+|-+$/g,""),Bs=(e,t)=>`${t}-${Ns(e)||"…"}-Resume.pdf`;function Ms(e){const t=e.url.trim(),s=e.job.trim(),i=e.panelOpen?e.text:"",a=!t&&e.panelOpen&&e.mode==="brief";if(!t&&!i.trim())return a?{ok:!1,field:"text",message:"Describe the resume you want first."}:{ok:!1,field:"url",message:"Paste a job link or a job description first."};if(t&&!/^https?:\/\/[^\s/?#]+\S*$/i.test(t))return{ok:!1,field:"url",message:"That is not a web link: paste the full link, starting with https://"};if(!t&&!s)return{ok:!1,field:"job",message:'Name this mission: it becomes the file name (e.g. "Acme Senior Frontend").'};const n=t?{url:t,job:s}:a?{brief:i,job:s}:{jd:i,job:s},l=(e.headline??"").trim();l&&(n.headline=l),e.pages==="fit"?n.options={pages:"fit"}:e.pages&&(n.max_pages=Number(e.pages));const c=Object.entries(e.sections??{}).filter(([,h])=>h===!1);return c.length&&(n.options={...n.options??{},sections:Object.fromEntries(c)}),{ok:!0,body:n}}const Hs="e.g. Acme Senior Frontend";function Us(e,t){return t?{note:"(optional for links)",required:!1}:e==="brief"?{note:"(required)",required:!0}:{note:"(required for a pasted JD)",required:!0}}const Kt=/\b(engineer|developer|designer|manager|architect|scientist|analyst|consultant|specialist|administrator|director|programmer|researcher|lead|intern|sre|devops)s?\b/i,Gs=[" | "," — "," – "," - "," @ "," at "];function oe(e){const t=e.split(/\s*[(,·|]|\.\s|\.$/)[0]?.trim()??"";return t&&t.length<=40&&t.split(/\s+/).length<=4&&!Kt.test(t)?t:""}const le=e=>{const t=e.replace(/^(job title|position|role)\s*:\s*/i,"").trim();return t.length<=70&&Kt.test(t)?t:""};function Vs(e){const t=e.split(/\r?\n/).map(l=>l.trim()).filter(Boolean),s=(t[0]??"").split(/(?<=[.!?])\s/)[0]?.replace(/[.!?]$/,"")??"";if(!s||s.length>120)return"";let i="",a="";for(const l of Gs){const c=s.toLowerCase().indexOf(l);if(c<=0)continue;const[h,y]=[s.slice(0,c).trim(),s.slice(c+l.length).trim()];if(le(h)&&oe(y)?[i,a]=[le(h),oe(y)]:l!==" at "&&le(y)&&oe(h)&&([i,a]=[le(y),oe(h)]),i)break}if(!i){if(i=le(s),!i)return"";const l=t.map(c=>/^about\s+(.+?)\s*:?$/i.exec(c)?.[1]??"").find(c=>c&&!/^(the|this|us|you|the role|the team|the job)$/i.test(c));a=l?oe(l):""}return(a&&!i.toLowerCase().includes(a.toLowerCase())?`${a} ${i}`:i).replace(/\s+/g," ").slice(0,120)}const Ws=(e,t)=>e.some(s=>(s.status==="queued"||s.status==="running")&&s.app_id===t),wt=e=>[...e.log].reverse().find(t=>!/^\s*->/.test(t))??"";function Ks({valid:e,invalid:t,duplicates:s,truncated:i}){const a=[`${e.length} link${e.length===1?"":"s"}`];return t.length&&a.push(`${t.length} invalid`),s&&a.push(`${s} duplicate${s===1?"":"s"}`),i&&a.push(`${i} over the limit`),a.join(" · ")}const Js=e=>`${e.length} edit${e.length>1?"s":""} made for this resume no longer appl${e.length>1?"y":"ies"}: the profile line changed afterwards (${e.join(", ")}). The profile text is shown instead; edit the line again to override it.`;function Qs(e){const t=Math.max(1,e.total||0);return e.top_gaps.map(([s,i])=>({term:s,n:i,label:`${i} of ${t} job${t>1?"s":""}`,bar:t>=3?Math.min(100,Math.round(100*i/t)):null,common:t>=3&&i/t>=.5}))}const Ys=["generated","applied","interview","offer","rejected","archived"];function Xs(e,t){if(!t||!e)return{mode:"pending"};const s=Ys.map(a=>[a,Number(e[a])||0]);if(s.reduce((a,[,n])=>a+n,0)<3){const a=s.filter(([,n])=>n>0).map(([n,l])=>`${l} ${n}`);return{mode:"text",text:a.length?a.join(" · "):"No missions yet"}}return{mode:"bars",max:Math.max(1,...s.map(([,a])=>a))}}function Zs(e){const t=e.section||(e.id.startsWith("summary/")?"Summary":"Line");if(!e.id.startsWith("skillgroup/"))return t;const s=l=>l.split(",").map(c=>c.trim()).filter(Boolean),[i,a]=[s(e.raw??""),s(e.text??"")],n=i.length>1&&i.join("|")!==a.join("|")&&[...i].sort().join("|")===[...a].sort().join("|");return`${t} · comma-separated${n?" · profile order; the resume reorders for this JD":""}`}const Ae=["generated","applied","interview","offer","rejected","archived"],z=Ae.filter(e=>e!=="archived"),Ue=[{value:"newest",label:"Newest"},{value:"oldest",label:"Oldest"},{value:"match",label:"Match %"},{value:"company",label:"Company A–Z"}],xe=[{value:0,label:"Any time"},{value:7,label:"Past week"},{value:30,label:"Past month"}],Z=Object.freeze({stages:[...z],q:"",sort:"newest",days:0}),O=50,Ge=100,Ve="bullmastiff.missions.filter",ei=864e5,ti=e=>typeof e=="string"&&Ae.includes(e),si=e=>Ue.some(t=>t.value===e),he=e=>{const t=new Set(e);return Ae.filter(s=>t.has(s))};function Xe(e){const t=e&&typeof e=="object"?e:{},s=he(Array.isArray(t.stages)?t.stages.filter(ti):[]),i=ii(t.days);return{stages:s.length?s:[...z],q:typeof t.q=="string"?t.q.slice(0,Ge):"",sort:si(t.sort)?t.sort:"newest",days:i}}const ii=e=>typeof e=="number"&&Number.isInteger(e)&&e>=1&&e<=365?e:0;function ai(e){return Xe({stages:e.statuses??[],q:(e.q??"").trim(),sort:e.sort??"newest",days:e.days??0})}const Jt=(e,t)=>e.length===t.length&&e.every((s,i)=>s===t[i]),We=(e,t)=>Jt(e.stages,t.stages)&&e.q===t.q&&e.sort===t.sort&&e.days===t.days,Qt=e=>We(e,Z),Ze=e=>z.every(t=>e.stages.includes(t)),se=e=>e.stages.includes("archived");function et(e){return{...e,stages:he([...z,...se(e)?["archived"]:[]])}}function ri(e,t){if(t==="archived")return tt(e);const s=se(e)?["archived"]:[];if(Ze(e))return{...e,stages:he([t,...s])};const i=e.stages.filter(n=>n!=="archived"),a=i.includes(t)?i.filter(n=>n!==t):[...i,t];return a.length?{...e,stages:he([...a,...s])}:et(e)}function tt(e){if(!se(e))return{...e,stages:he([...e.stages,"archived"])};const t=e.stages.filter(s=>s!=="archived");return{...e,stages:t.length?t:[...z]}}const ni=(e,t)=>({...e,stages:[t]}),oi=e=>({...Z,stages:[...z],sort:e.sort}),Ee=e=>e.normalize("NFD").replace(/[̀-ͯ]/g,"").toLowerCase(),Ke=e=>e.report?.source?.company?.trim()??"",li=e=>e.report?.source?.title?.trim()??"";function di(e){const t=e.events??[];for(let s=t.length-1;s>=0;s--){const i=t[s];if(i.kind==="status"&&i.detail.trim().endsWith(`-> ${e.status}`))return i.at_ms}return e.created_ms}const $t=new WeakMap,ci=e=>{let t=$t.get(e);return t===void 0&&(t=Ee(`${e.job} ${Ke(e)} ${li(e)}`),$t.set(e,t)),t},Yt=e=>Ee(e).split(/\s+/).filter(Boolean),Xt=(e,t)=>t.every(s=>ci(e).includes(s)),Zt=(e,t,s)=>!t||di(e)>=s-t*ei,be=(e,t)=>t.updated_ms-e.updated_ms||t.created_ms-e.created_ms,pi={newest:be,oldest:(e,t)=>-be(e,t),match:(e,t)=>(t.report?.match_pct??0)-(e.report?.match_pct??0)||be(e,t),company:(e,t)=>Ee(Ke(e)||e.job).localeCompare(Ee(Ke(t)||t.job))||be(e,t)};function hi(e,t,s){const i=Yt(t.q);return e.filter(a=>t.stages.includes(a.status)&&Xt(a,i)&&Zt(a,t.days,s)).sort(pi[t.sort])}function ui(e,t,s){const i=Yt(t.q),a=Object.fromEntries(Ae.map(n=>[n,0]));for(const n of e)a[n.status]!==void 0&&Xt(n,i)&&Zt(n,t.days,s)&&a[n.status]++;return a}const fi=e=>xe.find(t=>t.value===e)?.label??`Past ${e} days`;function ke(e){const t=[],s=e.stages.filter(i=>i!=="archived");return s.length?(Ze(e)||t.push({key:"stages",label:`Stage: ${s.map(G).join(", ")}`}),se(e)&&t.push({key:"archived",label:"Archived shown"})):t.push({key:"stages",label:"Stage: Archived"}),e.q.trim()&&t.push({key:"q",label:`“${e.q.trim()}”`}),e.days&&t.push({key:"days",label:fi(e.days)}),t}function mi(e,t){switch(t){case"stages":return se(e)&&e.stages.length>1?et(e):{...e,stages:[...z]};case"archived":return tt(e);case"q":return{...e,q:""};case"days":return{...e,days:0}}}function bi(e){const t=ke(e).map(s=>s.label.replace(/^Stage: /,""));return t.length?t.join(" · "):"every stage but Archived"}function xt(e){const t=new URLSearchParams;Jt(e.stages,Z.stages)||t.set("stage",e.stages.join(",")),e.q&&t.set("q",e.q),e.sort!=="newest"&&t.set("sort",e.sort),e.days&&t.set("days",String(e.days));const s=t.toString().replace(/%2C/g,",");return s?`#resumes?${s}`:"#resumes"}function es(e){const t=/^#\/?resumes\?(.*)$/.exec(e);if(!t)return null;const s=new URLSearchParams(t[1]);return["stage","q","sort","days"].some(i=>s.has(i))?Xe({stages:(s.get("stage")??"").split(",").filter(Boolean),q:s.get("q")??"",sort:s.get("sort")??"newest",days:Number(s.get("days")??0)}):null}function je(){try{return typeof localStorage>"u"?null:localStorage}catch{return null}}function gi(e=je()){if(!e)return null;try{const t=e.getItem(Ve);if(!t)return null;const s=Xe(JSON.parse(t));return Qt(s)?null:s}catch{return null}}function vi(e,t=je()){if(t)try{Qt(e)?t.removeItem(Ve):t.setItem(Ve,JSON.stringify(e))}catch{}}function yi(e,t=je()){try{return t?.getItem(e)==="1"}catch{return!1}}function wi(e,t,s=je()){try{t?s?.setItem(e,"1"):s?.removeItem(e)}catch{}}const $i=(e,t)=>`Rebuild all stale (${e}${t?` · ${t} hidden`:""})`;function xi(e,t){return e===1?`Build the 1 out-of-date resume again${t?", hidden by filters":""}`:`Build all ${e} out-of-date resumes again, one at a time${t?`, ${t} hidden by filters included`:""}`}const kt=(e,t)=>e===t?`${t} mission${t===1?"":"s"}`:`Showing ${e} of ${t}`,ki=I`
  .mfilter {
    position: relative;
    display: grid;
    /* no-hidden-text resumes-2 (D3): a long search chip never widens the column (an auto column
       grew to the chip and pushed the page sideways at 390). */
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
  }
  .mf-top {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
  }
  .mf-top > .btn {
    flex: none;
  }
  .mf-search {
    flex: 1 1 0;
    min-width: 0;
    min-height: var(--target-min);
  }
  .mf-panel {
    display: grid;
    gap: var(--sp-2);
  }
  /* no-hidden-text resumes-5 (D2): the pills wrap at every width. A sideways row with a hidden
     scrollbar and a fade hid Interview, Offer, Rejected and Show archived from a mouse user. */
  .mf-stages {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .mf-stages > * {
    flex: none;
    white-space: nowrap;
  }
  /* Stage toggles (aria-pressed): sentence-case pills, so six fit the 280px column in two rows. */
  .mf-pill {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: var(--target-min);
    padding: 0 var(--sp-2);
    border: 1px solid var(--line-2);
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--text);
    font: var(--fs-xs) / var(--lh-tight) var(--font);
    cursor: pointer;
  }
  .mf-pill:hover {
    border-color: var(--accent);
  }
  .mf-pill:focus-visible {
    outline: var(--focus-outline);
    outline-offset: var(--focus-outline-offset);
  }
  /* Pressed: a tint, the accent border and bold text, so it is never colour alone. */
  .mf-pill[aria-pressed='true'] {
    border-color: var(--accent);
    background: rgb(var(--accent-rgb) / 0.26);
    font-weight: var(--fw-strong);
  }
  .mf-pill .n {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .mf-pill[aria-pressed='true'] .n {
    color: var(--text);
  }
  .mf-pill.arch {
    border-style: dashed;
  }
  .mf-pill.arch[aria-pressed='true'] {
    border-style: solid;
  }
  .mf-view {
    flex: none;
    margin-left: auto;
    padding-inline: var(--sp-1);
    white-space: nowrap;
  }
  .mf-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-1) var(--sp-2);
  }
  .mf-chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    min-width: 0;
  }
  .mf-chip {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: var(--target-min);
    max-width: 100%;
    padding: 0 var(--sp-2);
    border: 1px solid var(--line-2);
    border-radius: var(--radius-pill);
    background: var(--panel-2);
    color: var(--text);
    font: var(--fs-xs) / var(--lh-tight) var(--font);
    cursor: pointer;
  }
  .mf-chip span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mf-chip:hover {
    border-color: var(--accent);
  }
  .mf-chip:focus-visible,
  .fbtn:focus-visible {
    outline: var(--focus-outline);
    outline-offset: var(--focus-outline-offset);
  }
  .mf-status {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-xs);
    font-variant-numeric: tabular-nums;
  }
  .mf-hidden {
    margin: 0 0 var(--sp-2);
    color: var(--muted);
    font-size: var(--fs-xs);
  }
  .linkish {
    min-height: var(--target-min);
    padding: 0;
    border: 0;
    background: none;
    color: var(--info);
    font: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  .linkish:focus-visible {
    outline: var(--focus-outline);
    outline-offset: var(--focus-outline-offset);
  }

  /* The list scrolls on its own (D8): its height is set from the space left in the column. */
  .mlist-wrap {
    position: relative;
  }
  .mlist-wrap::before,
  .mlist-wrap::after {
    content: '';
    position: absolute;
    left: 0;
    right: 10px;
    z-index: 1;
    height: var(--sp-6);
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--dur-fast) var(--ease);
  }
  .mlist-wrap::before {
    top: 0;
    background: linear-gradient(var(--panel), transparent);
  }
  .mlist-wrap::after {
    bottom: 0;
    background: linear-gradient(transparent, var(--panel));
  }
  .mlist-wrap[data-more-above='true']::before,
  .mlist-wrap[data-more-below='true']::after {
    opacity: 1;
  }
  .missions {
    /* The containing block of the cards' visually hidden labels: they must not hang outside it. */
    position: relative;
    max-height: var(--mlist-max, 70dvh);
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
    /* Room for focus rings inside the scroll box. */
    padding: var(--sp-1);
    margin: calc(-1 * var(--sp-1));
  }
  @supports not selector(::-webkit-scrollbar) {
    .missions {
      scrollbar-width: thin;
      scrollbar-color: var(--line-2) transparent;
    }
  }
  .missions::-webkit-scrollbar {
    width: 8px;
  }
  .missions::-webkit-scrollbar-track {
    background: transparent;
  }
  .missions::-webkit-scrollbar-thumb {
    border-radius: var(--radius-pill);
    background: var(--line-2);
  }
  .missions::-webkit-scrollbar-thumb:hover {
    background: var(--muted);
  }
  .more-row {
    display: flex;
    justify-content: center;
    padding: var(--sp-2) 0;
  }

  /* Compact list (D13): the open card keeps its notes and actions. */
  .mcard.dense:not(.active) .row,
  .mcard.dense:not(.active) .tags {
    display: none;
  }

  /* Funnel rows are quick filters (bar mode). */
  .fbtn {
    width: 100%;
    min-height: var(--target-min);
    padding: 0 var(--sp-1);
    margin: 0 calc(-1 * var(--sp-1));
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    box-sizing: content-box;
  }
  .fbtn:hover {
    background: var(--panel-2);
  }
  .fbtn[aria-pressed='true'] > span:first-child {
    color: var(--accent);
    font-weight: var(--fw-strong);
  }

  /* A phone (D12): the bar sticks, the filters fold into a popover. */
  :host([data-narrow]) .mfilter {
    position: sticky;
    top: calc(var(--tut-sticky-top, 0px) + env(safe-area-inset-top, 0px));
    z-index: 3;
    margin-inline: calc(-1 * var(--sp-2));
    padding: var(--sp-2);
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }
  :host([data-narrow]) .mf-panel {
    position: absolute;
    top: calc(100% + var(--sp-1));
    left: 0;
    right: 0;
    z-index: var(--z-popover);
    padding: var(--sp-3);
    border: var(--border);
    border-radius: var(--radius-lg);
    background: var(--panel);
    box-shadow: var(--elev-3);
  }
  :host([data-narrow]) .mf-panel[hidden] {
    display: none;
  }
  :host([data-narrow]) .missions {
    max-height: 70dvh;
  }
`,St=e=>`Generating the ${e.toLowerCase()}…`,Je=[{kind:"cover_letter",label:"Cover letter",blurb:"A letter for this job, written only from your profile.",pdf:!0,needsQuestions:!1},{kind:"answers",label:"Application answers",blurb:"Answers to the questions on the application form, from your profile.",pdf:!1,needsQuestions:!0},{kind:"interview_prep",label:"Interview prep",blurb:"Likely questions for this job and the evidence from your profile to answer them.",pdf:!1,needsQuestions:!1}];function Si(e){return Je.find(t=>t.kind===e)??Je[0]}const ts=20;function _i(e){return e.split(/\r?\n/).map(t=>t.trim().replace(/^(?:\d{1,2}[.)]|[-*•])\s*/,"").trim()).filter(t=>t.length>0).slice(0,ts)}function Fe(e){return e.status==="approved"?"This text is approved. Regenerating replaces it with a new draft that you have to review and approve again.":e.edited?"You edited this text by hand. Regenerating replaces your edits with a new draft.":null}function Ei(e){return e.status==="approved"?{text:"Approved",tone:"ok"}:{text:"DRAFT",tone:"warn"}}function Ci(e){return e.answered?e.note?.trim()?{text:"Needs your input",tone:"warn",icon:"pencil-square"}:{text:"Answered",tone:"ok",icon:"check2"}:{text:"Not answered",tone:"warn",icon:"exclamation-circle"}}function Ai(e){return`Confirm: I read this ${e.toLowerCase()} and approve it`}function Pe(e,t){return t.status==="approved"?`${e}: approved`:`${e}: Draft, not approved`}function ji(e,t){const s=["Selecting evidence",...t?["Polishing"]:[],"Checking facts"],i=e.steps.length?e.steps:[e.step],a=i.map(n=>({name:n,state:n===e.step&&e.state==="running"?"current":"done"}));for(const n of s)i.includes(n)||a.push({name:n,state:"todo"});return a}const Di=400;var Ti=Object.defineProperty,Ri=Object.getOwnPropertyDescriptor,_=(e,t,s,i)=>{for(var a=i>1?void 0:i?Ri(t,s):t,n=e.length-1,l;n>=0;n--)(l=e[n])&&(a=(i?l(t,s,a):l(a))||a);return i&&a&&Ti(t,s,a),a};let x=class extends te{constructor(){super(...arguments),this.app=null,this.kind="cover_letter",this.open=!1,this.phase="loading",this.doc=null,this.job=null,this.polish=!1,this.ai=new _e(this,us),this.questions="",this.questionsError="",this.failure=null,this.editError=null,this.loadError="",this.note="",this.editing=!1,this.editText="",this.confirmReplace=!1,this.confirmApprove=!1,this.clientElapsed=0,this.narrow=!1,this.narrowQuery=null,this.onNarrow=()=>{this.narrow=!!this.narrowQuery?.matches},this.key="",this.poll=null,this.tick=null,this.loadCtrl=null,this.origin="form",this.escArmed=e=>{e.key!=="Escape"||!this.confirmApprove||!this.open||(e.preventDefault(),e.stopPropagation(),this.disarmApprove())},this.onAssistantChanged=e=>{const t=e.detail?.areas??[],s=this.doc;!t.includes("documents")||!s||!this.open||this.editing||b.documents.get(s.id).then(i=>{this.doc?.id===i.id&&!this.editing&&(this.doc=i)},()=>{})},this.openSeq=0,this.approveAction=e=>{const t=this.doc;return t?b.documents.approve(t.id,t.version,{signal:e}):Promise.resolve(null)},this.saveEditAction=e=>{this.editError=null;const t=this.doc;return t?b.documents.edit(t.id,{body:this.editText,version:t.version},{signal:e}):Promise.resolve(null)},this.pdfAction=async e=>{const t=this.doc;if(!t)return null;const s=await b.documents.pdf(t.id,{signal:e});return Me(s.blob,s.filename),s.filename}}get def(){return Si(this.kind)}connectedCallback(){super.connectedCallback(),fs(),this.addEventListener("keydown",this.escArmed,!0),this.narrowQuery=typeof window.matchMedia=="function"?window.matchMedia(Bt("sm")):null,this.narrowQuery?.addEventListener("change",this.onNarrow),this.onNarrow(),window.addEventListener("hud-assistant-changed",this.onAssistantChanged)}updated(e){super.updated(e);const t=this.doc;Ne("document",this.open&&this.editing&&t&&this.editText!==t.body?t.id:null)}disconnectedCallback(){super.disconnectedCallback(),this.removeEventListener("keydown",this.escArmed,!0),this.narrowQuery?.removeEventListener("change",this.onNarrow),window.removeEventListener("hud-assistant-changed",this.onAssistantChanged),Ne("document",null),this.stopPolling(),this.loadCtrl?.abort()}dismiss(){this.stopPolling(),this.key="",this.doc=null,this.job=null,this.phase="loading",this.open=!1}show(e,t){const s=`${e.id}:${t}`;this.app=e,this.kind=t,this.open=!0,!(s===this.key&&this.phase==="running")&&(this.stopPolling(),this.key=s,this.doc=null,this.job=null,this.failure=null,this.note="",this.editing=!1,this.confirmReplace=!1,this.confirmApprove=!1,this.questionsError="",this.polish=!1,t!=="answers"&&(this.questions=""),this.loadLatest())}async openDocument(e,t){const s=++this.openSeq;let i;try{i=await b.documents.get(e)}catch(n){if(T(n)||s!==this.openSeq)return;S.show({message:"That document no longer exists",variant:"error",key:"deep-link"});return}if(s!==this.openSeq)return;const a=this.app;if(!a||!i.app_id||i.app_id!==a.id){S.show({message:"Its mission was deleted: open it from Documents",variant:"error",key:"deep-link"});return}this.stopPolling(),this.loadCtrl?.abort(),this.kind=i.kind,this.key=`${a.id}:${i.kind}`,this.doc=i,this.job=null,this.failure=null,this.note="",this.editing=!1,this.confirmReplace=!1,this.confirmApprove=!1,this.questionsError="",this.polish=!1,this.phase="doc",this.open=!0,f(Pe(this.def.label,i)),this.focusAfter(t==="approve"&&i.status!=="approved"?"approve":"primary-doc"),this.updateComplete.then(()=>v("resumes:generator-opened"))}close(){this.open=!1,this.dispatchEvent(new CustomEvent("hud-generator-close",{bubbles:!0,composed:!0})),v("resumes:generator-closed")}async loadLatest(){const e=this.app;if(!e)return;const t=this.key;this.loadCtrl?.abort();const s=new AbortController;this.loadCtrl=s,this.phase="loading",this.loadError="";try{const{documents:i}=await b.documents.list({kind:this.kind,app_id:e.id},{signal:s.signal});if(t!==this.key)return;const a=[...i].sort((n,l)=>l.updated_ms-n.updated_ms)[0]??null;this.doc=a,this.phase=a?"doc":"form",a&&f(Pe(this.def.label,a)),this.focusAfter(a?"primary-doc":"primary-form"),this.updateComplete.then(()=>v("resumes:generator-opened"))}catch(i){if(T(i)||t!==this.key)return;this.loadError=i instanceof Error?i.message:String(i),this.phase="load-error"}}focusAfter(e){this.updateComplete.then(()=>{const t=a=>this.renderRoot.querySelector(a);let s=null;if(e==="primary-doc"){t(".gen")?.scrollIntoView?.({block:"start"}),t('[data-testid="gen-doc-status"]')?.focus({preventScroll:!0});return}e==="primary-form"?s=this.def.needsQuestions?t("#gen-questions"):t('[data-testid="gen-start"]'):e==="approve"?s=t('[data-testid="gen-approve"]'):e==="approve-confirm"?s=t('[data-testid="gen-approve-confirm"]'):e==="questions"?s=t("#gen-questions"):e==="edit"?s=t('[data-testid="gen-edit-text"]'):e==="keep"?s=t('[data-testid="gen-replace-no"]'):s=t('[data-testid="gen-regenerate"]');const i=s?.shadowRoot?.querySelector("button")??s;if(i?.focus(),i&&i.closest('[slot="footer"]')&&this.renderRoot.activeElement!==i){const a=this.renderRoot.querySelector("hud-drawer");requestAnimationFrame(()=>{a?.updateComplete?.then(()=>i.focus())})}})}startNew(){if(this.phase==="running"||!this.app)return;const e=this.def.needsQuestions?_i(this.questions):[];if(this.def.needsQuestions&&!e.length){this.questionsError="Paste at least one question from the application form, one per line.",this.focusAfter("questions");return}this.questionsError="";const t=this.app;this.runJob("form",(s,i)=>b.generate.start(this.kind,{app_id:t.id,polish:i,...e.length?{questions:e}:{}},{signal:s}))}regenerate(e){const t=this.doc;if(!t||this.phase==="running")return;if(this.confirmApprove=!1,!e&&Fe(t)){this.confirmReplace=!0,this.focusAfter("keep"),this.updateComplete.then(()=>v("resumes:gen-replace-asked"));return}this.confirmReplace=!1;const s=!!Fe(t);this.runJob("doc",(i,a)=>b.documents.regenerate(t.id,{version:t.version,confirm:s,polish:a},{signal:i}))}keepText(){this.confirmReplace=!1,this.focusAfter("regenerate")}async runJob(e,t){const s=this.key;this.origin=e,this.failure=null,this.note="",this.editing=!1,this.phase="running",this.job=null,this.startTick(),f(`Generating the ${this.def.label.toLowerCase()}…`);const i=()=>{this.runJob(e,t)};try{const{job_id:a}=await t(new AbortController().signal,this.polish&&it(this.ai.value)!==!1);if(s!==this.key)return;this.job={id:a,kind:this.kind,state:"running",step:"Selecting evidence",steps:["Selecting evidence"],started_ms:Date.now(),elapsed_ms:0,document:null,error:null},this.schedulePoll(s,i),this.updateComplete.then(()=>v("resumes:gen-started"))}catch(a){if(s!==this.key)return;this.fail(a instanceof Error?a.message:String(a),i)}}schedulePoll(e,t){this.poll=setTimeout(()=>{this.pollOnce(e,t)},Di)}async pollOnce(e,t){const s=this.job?.id;if(!s||e!==this.key||this.phase!=="running")return;let i;try{i=await b.generate.job(s)}catch(a){if(e!==this.key||this.phase!=="running")return;this.fail(`Lost track of the generator: ${a instanceof Error?a.message:String(a)}`,t);return}if(!(e!==this.key||this.phase!=="running"||this.job?.id!==s)){if(this.job=i,i.state==="running")return this.schedulePoll(e,t);if(this.stopPolling(),i.state!=="cancelled"){if(i.document){this.doc=i.document,this.phase="doc",this.confirmReplace=!1,i.state==="failed"&&i.error&&(this.note=i.error.message),this.confirmApprove=!1,f(`${this.def.label} draft ready. Draft, not approved: read it before you approve it.`),this.focusAfter("primary-doc"),this.updateComplete.then(()=>v("resumes:generated"));return}this.fail(i.error?.message??"The generator stopped without a document.",t)}}}fail(e,t){this.stopPolling(),this.phase=this.origin==="doc"&&this.doc?"doc":"form",this.failure={message:e,retry:t}}async cancel(){const e=this.job?.id;if(this.stopPolling(),this.phase=this.origin==="doc"&&this.doc?"doc":"form",this.note=this.origin==="doc"?"Cancelled. The text was not replaced.":"Cancelled. Nothing was saved.",f(this.note),this.focusAfter(this.phase==="doc"?"regenerate":"primary-form"),this.updateComplete.then(()=>v("resumes:gen-cancelled")),e)try{await b.generate.cancel(e)}catch{}}startTick(){this.stopTick();const e=Date.now();this.clientElapsed=0,this.tick=setInterval(()=>this.clientElapsed=Date.now()-e,500)}stopTick(){this.tick&&clearInterval(this.tick),this.tick=null}stopPolling(){this.poll&&clearTimeout(this.poll),this.poll=null,this.stopTick()}armApprove(){!this.doc||this.phase!=="doc"||(this.confirmReplace=!1,this.confirmApprove=!0,f("Confirm the approval"),this.focusAfter("approve-confirm"))}disarmApprove(){this.confirmApprove=!1,this.focusAfter("approve")}onApproved(e){e.detail&&(this.confirmApprove=!1,this.doc=e.detail,this.note="",f(`${this.def.label} approved.`),this.focusAfter("regenerate"),this.updateComplete.then(()=>v("resumes:approved")))}startEdit(){this.doc&&(this.editError=null,this.editText=this.doc.body,this.editing=!0,this.confirmReplace=!1,this.confirmApprove=!1,this.focusAfter("edit"))}onEdited(e){e.detail&&(this.doc=e.detail,this.editing=!1,this.note="",f("Saved. It is a draft until you approve it."),this.focusAfter("primary-doc"),this.updateComplete.then(()=>v("resumes:gen-edited")))}async onEditFailed(e){const t=e.detail,s=t instanceof A&&t.status===409;this.editError=s?{message:"This document changed since you opened it (in another tab or with the assistant). Your text is still here, not saved.",refused:!1,conflict:!0}:{message:t instanceof Error&&t.message?t.message:"Not saved.",refused:t instanceof A&&!t.retryable},await this.updateComplete,this.renderRoot.querySelector('[data-testid="gen-edit-text"]')?.focus()}async overwriteEdit(){const e=this.doc;if(e)try{const t=await b.documents.get(e.id);this.doc=t;const s=await b.documents.edit(t.id,{body:this.editText,version:t.version});this.onEdited(new CustomEvent("hud-done",{detail:s}))}catch(t){this.onEditFailed(new CustomEvent("hud-error",{detail:t}))}}async reloadEdit(){const e=this.doc;if(e)try{const t=await b.documents.get(e.id);this.doc=t,this.editText=t.body,this.editError=null,f("Reloaded the saved document; your edits were discarded."),await this.updateComplete,this.renderRoot.querySelector('[data-testid="gen-edit-text"]')?.focus()}catch(t){this.editError={message:t instanceof Error?t.message:String(t),refused:!1}}}cancelEdit(){this.editError=null,this.editing=!1,this.focusAfter("primary-doc")}newDraft(){this.phase="form",this.note="",this.failure=null,this.confirmReplace=!1,this.confirmApprove=!1,this.editing=!1,this.focusAfter("primary-form")}renderPolish(){return it(this.ai.value)===!1?r`<hud-ai-needed size="sm" icon="stars" label="Polish the wording" button-testid="gen-polish"></hud-ai-needed>`:r`<sl-switch
      data-testid="gen-polish"
      .checked=${this.polish}
      @sl-change=${e=>this.polish=e.target.checked}
      >Polish the wording with your connected Claude (optional)
      <div slot="help-text">
        Sends the draft and the job description, never your contact details.<hud-info-tip
          in-modal
          label="About Polish"
          text="It sends the draft and the job description, never your contact details; every sentence is fact-checked again."
        ></hud-info-tip>
      </div>
    </sl-switch>`}renderFailure(e=!1){if(!this.failure)return o;const t=this.failure,s=e?`${t.message.replace(/[.\s]+$/,"")}. Press Generate draft to try again.`:t.message;return r`<hud-error data-testid="gen-error" heading="Not generated" message=${s} ?no-retry=${e} @hud-retry=${()=>t.retry()}></hud-error>`}renderForm(){const e=this.def;return r`<form class="gen" novalidate @submit=${t=>{t.preventDefault(),this.startNew()}}>
      <p class="hint">${e.blurb} It stays a draft until you approve it.</p>
      ${e.needsQuestions?r`<div class="field">
            <label class="field-label" for="gen-questions">Questions from the application</label>
            <textarea
              id="gen-questions"
              class="field-input"
              data-testid="gen-questions"
              aria-invalid=${this.questionsError?"true":"false"}
              aria-describedby=${this.questionsError?"gen-questions-help gen-questions-error":"gen-questions-help"}
              placeholder="Why do you want to work here?"
              .value=${this.questions}
              @input=${t=>{this.questions=t.target.value,this.questionsError&&(this.questionsError="")}}
            ></textarea>
            <p class="field-help" id="gen-questions-help">One per line, at most ${ts}.</p>
            ${this.questionsError?r`<p class="field-error" id="gen-questions-error" data-testid="gen-questions-error"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.questionsError}</p>`:o}
          </div>`:o}
      ${this.renderPolish()} ${this.renderFailure(!0)}
      ${this.note?r`<p class="note" data-testid="gen-note" role="status">${this.note}</p>`:o}
    </form>`}renderFormFoot(){return r`<div slot="footer" class="gen-foot form-foot" data-testid="gen-form-foot">
      <div class="more">
        ${this.doc?r`<button type="button" class="btn ghost" data-testid="gen-back" @click=${()=>this.phase="doc"}>Back to the draft</button>`:o}
        <button type="button" class="btn ai solid" data-testid="gen-start" @click=${()=>this.startNew()} data-tutorial="gen-start"><sl-icon name="stars" aria-hidden="true"></sl-icon>Generate draft</button>
      </div>
    </div>`}renderProgress(){const e=this.job,t=ji(e??{step:"Selecting evidence",steps:[],state:"running"},this.polish),s=Math.max(e?.elapsed_ms??0,this.clientElapsed);return r`<div class="progress" data-testid="gen-progress" data-tutorial-busy=${St(this.def.label)} role="status" aria-live="polite" aria-busy="true">
      <div class="progress-head">
        <span>${St(this.def.label)}</span>
        <span class="elapsed" aria-label="Elapsed">${Mt(s)}</span>
      </div>
      <ol class="steps" aria-label="Steps">
        ${t.map(i=>r`<li class=${i.state}>
            <span class="ico" aria-hidden="true">${i.state==="done"?r`<sl-icon name="check2"></sl-icon>`:i.state==="current"?r`<span class="spin"></span>`:r`<sl-icon name="hourglass-split"></sl-icon>`}</span>
            <span>${i.name}${i.state==="done"?" (done)":i.state==="current"?" (now)":""}</span>
          </li>`)}
      </ol>
      <p class="hint">Closing this panel doesn't stop it. Cancel stops it; nothing is saved.</p>
      <div class="actions">
        <button type="button" class="btn" data-testid="gen-cancel" data-tutorial="gen-cancel" @click=${()=>{this.cancel()}}><sl-icon name="stop-fill" aria-hidden="true"></sl-icon>Cancel</button>
      </div>
    </div>`}renderDoc(e){const t=Ei(e),s=e.status==="approved";return r`<div class="gen" data-testid="gen-doc">
      <div class="status-line" data-testid="gen-doc-status" tabindex="-1" role="group" aria-label=${Pe(this.def.label,e)}>
        <hud-chip data-testid="gen-status" tone=${t.tone}>${t.text}</hud-chip>
        ${e.edited?r`<hud-chip data-testid="gen-edited">Edited by hand</hud-chip>`:o}
        ${e.polished?r`<hud-chip tone="accent">Polished</hud-chip>`:o}
        <span class="note">${e.word_count} words</span>
      </div>
      ${s?r`<p class="hint">Approved. You can use it; editing or regenerating makes it a draft again.</p>`:r`<p class="draft-banner">Draft: not approved. Read it, edit what you want, then approve it.${this.def.pdf?" Until then its PDF is watermarked DRAFT.":""}</p>`}
      ${e.notes.map(i=>r`<p class="note">${i}</p>`)}
      ${this.note?r`<p class="note" data-testid="gen-note" role="status">${this.note}</p>`:o}
      ${this.renderFailure()}
      ${this.editing?r`<div class="field">
            <label class="field-label" for="gen-edit-text">Edit the text</label>
            <p class="field-help" id="gen-edit-help">Checked against your profile when you save.</p>
            <textarea
              id="gen-edit-text"
              class="field-input"
              data-size="lg"
              data-testid="gen-edit-text"
              aria-invalid=${this.editError?"true":"false"}
              aria-describedby=${this.editError?"gen-edit-help gen-edit-error":"gen-edit-help"}
              .value=${this.editText}
              @input=${i=>this.editText=i.target.value}
            ></textarea>
            <div class="actions">
              <hud-busy-button
                data-testid="gen-edit-save"
                .anchor=${"gen-edit-save"}
                variant="primary"
                label="Save"
                busy-label="Checking and saving…"
                no-inline-error
                .action=${this.saveEditAction}
                @hud-done=${i=>this.onEdited(i)}
                @hud-error=${i=>{this.onEditFailed(i)}}
              ></hud-busy-button>
              <button type="button" class="btn ghost" data-testid="gen-edit-cancel" @click=${()=>this.cancelEdit()}>Cancel</button>
            </div>
            ${this.editError?r`<div class="field-error" id="gen-edit-error" data-testid="gen-edit-error" role="alert">
                  ${this.editError.message}${this.editError.refused?r` <span class="hint">Remove that claim, or add it to your profile first if it is true. Then save again.</span>`:o}
                  ${this.editError.conflict?r`<div class="actions" data-testid="gen-edit-conflict">
                        <button type="button" class="btn sm warning" data-testid="gen-edit-overwrite" @click=${()=>{this.overwriteEdit()}}><sl-icon name="floppy" aria-hidden="true"></sl-icon>Overwrite with my text</button>
                        <button type="button" class="btn sm" data-testid="gen-edit-reload" @click=${()=>{this.reloadEdit()}}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Discard my edits and reload</button>
                      </div>`:o}
                </div>`:o}
          </div>`:r`<pre class="body ${s?"":"draft"}" data-testid="gen-body" tabindex="0" aria-label="${this.def.label} text">${e.body}</pre>`}
      ${e.items.length?r`<div>
            <h3 class="panel-title">Questions</h3>
            <ul class="items" data-testid="gen-items">
              ${e.items.map(i=>r`<li>
                  ${(a=>r`<hud-chip data-testid="gen-item-chip" tone=${a.tone}><sl-icon name=${a.icon} aria-hidden="true"></sl-icon>${a.text}</hud-chip>`)(Ci(i))}
                  <span>${i.question}</span>${i.note?r`<span class="note">${i.note}</span>`:o}
                </li>`)}
            </ul>
          </div>`:o}
      ${e.missing.length?r`<div>
            <h3 class="panel-title">Asked for, not in your profile</h3>
            <p class="hint">Left out on purpose: add them to your profile only if they are true.</p>
            <div class="chips">${e.missing.map(i=>r`<hud-chip>${i}</hud-chip>`)}</div>
          </div>`:o}
      ${this.confirmReplace?r`<div class="confirm" data-testid="gen-replace-confirm" role="alertdialog" aria-labelledby="gen-replace-text">
            <p id="gen-replace-text">${Fe(e)}</p>
            <div class="confirm-row">
              <button type="button" class="btn ghost" data-testid="gen-replace-no" @click=${()=>this.keepText()}>Keep this text</button>
              <button type="button" class="btn warning solid" data-testid="gen-replace-yes" data-tutorial="gen-replace-yes" @click=${()=>this.regenerate(!0)}><sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Replace with a new draft</button>
            </div>
          </div>`:o}
      ${this.editing?o:this.renderPolish()}
    </div>`}renderDocFoot(e){const t=e.status==="approved",s=r`<hud-copy-button
      data-testid="gen-copy"
      in-modal
      item-title=${e.job?`${this.def.label} · ${e.job}`:this.def.label}
      draft=${t?"":"approval"}
      .text=${e.body}
    ></hud-copy-button>`;return r`<div slot="footer" class="gen-foot" data-testid="gen-foot">
      ${!t&&this.confirmApprove?this.renderApproveConfirm():o}
      ${this.narrow?r`<div class="copy-row">${s}</div>`:o}
      <div class="more" role="group" aria-label="Draft actions">
        ${this.narrow?this.renderFootMenu():r`<div class="sec">
              ${s}
              <button type="button" class="btn ghost" data-testid="gen-new" @click=${()=>this.newDraft()}><sl-icon name="plus-lg" aria-hidden="true"></sl-icon>New draft</button>
              ${this.def.pdf?r`<hud-busy-button data-testid="gen-pdf" icon="file-earmark-pdf" label="Download PDF" busy-label="Rendering the PDF…" cancellable .action=${this.pdfAction}></hud-busy-button>`:o}
              <button type="button" class="btn" data-testid="gen-regenerate" data-tutorial="gen-regenerate" aria-expanded=${this.confirmReplace?"true":"false"} @click=${()=>this.regenerate(!1)}>
                <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Regenerate
              </button>
            </div>`}
        <div class="pri">
          <button type="button" class="btn" data-testid="gen-edit" data-tutorial="gen-edit" @click=${()=>this.startEdit()}><sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit</button>
          ${t||this.confirmApprove?o:r`<button type="button" class="btn success" data-testid="gen-approve" data-tutorial="gen-approve" aria-expanded="false" @click=${()=>this.armApprove()}><sl-icon name="patch-check" aria-hidden="true"></sl-icon>Approve</button>`}
        </div>
      </div>
    </div>`}renderApproveConfirm(){return r`<div
      class="confirm-row"
      data-testid="gen-approve-row"
      role="group"
      aria-labelledby="gen-approve-q"
    >
      <span class="q" id="gen-approve-q">Approve this ${this.def.label.toLowerCase()}?</span>
      <button type="button" class="btn ghost" data-testid="gen-approve-cancel" @click=${()=>this.disarmApprove()}>Cancel</button>
      <hud-busy-button
        data-testid="gen-approve-confirm"
        .anchor=${"gen-approve"}
        variant="primary"
        icon="patch-check"
        label=${Ai(this.def.label)}
        busy-label="Approving…"
        .action=${this.approveAction}
        @hud-done=${e=>this.onApproved(e)}
      ></hud-busy-button>
    </div>`}renderFootMenu(){return r`<sl-dropdown
      placement="top-start"
      data-testid="gen-foot-more-menu"
      @sl-select=${e=>{const t=e.detail.item.value;t==="new"?this.newDraft():t==="pdf"?this.pdfFromMenu():this.regenerate(!1)}}
    >
      <button slot="trigger" type="button" class="btn" data-testid="gen-foot-more" data-tutorial="gen-regenerate" aria-label="More: new draft${this.def.pdf?", download PDF":""}, regenerate">
        <sl-icon name="three-dots" aria-hidden="true"></sl-icon>More<sl-icon class="chev" name="chevron-up" aria-hidden="true"></sl-icon>
      </button>
      <sl-menu aria-label="More draft actions">
        <sl-menu-item value="new" data-testid="gen-new"><sl-icon slot="prefix" name="plus-lg" aria-hidden="true"></sl-icon>New draft</sl-menu-item>
        ${this.def.pdf?r`<sl-menu-item value="pdf" data-testid="gen-pdf"><sl-icon slot="prefix" name="file-earmark-pdf" aria-hidden="true"></sl-icon>Download PDF</sl-menu-item>`:o}
        <sl-menu-item value="regenerate" data-testid="gen-regenerate"><sl-icon slot="prefix" name="arrow-clockwise" aria-hidden="true"></sl-icon>Regenerate</sl-menu-item>
      </sl-menu>
    </sl-dropdown>`}async pdfFromMenu(){this.failure=null,this.note="Rendering the PDF…",f(this.note);try{const e=await this.pdfAction(new AbortController().signal);this.note=e?`Downloaded ${e}`:"",e&&f(this.note)}catch(e){this.note="",this.failure={message:e instanceof Error?e.message:String(e),retry:()=>{this.pdfFromMenu()}}}}renderBody(){switch(this.phase){case"loading":return r`<hud-state kind="loading" heading="Loading your ${this.def.label.toLowerCase()} drafts…"></hud-state>`;case"load-error":return r`<hud-error heading="Couldn't load your drafts" message=${this.loadError} @hud-retry=${()=>{this.loadLatest()}}></hud-error>`;case"running":return this.renderProgress();case"doc":return this.doc?this.renderDoc(this.doc):this.renderForm();default:return this.renderForm()}}render(){const e=this.app?`${this.def.label}: ${this.app.job}`:this.def.label;return r`<hud-drawer data-testid="generator" label=${e} .open=${this.open} ?modeless=${$.active.get()} .anchor=${"gen"} @hud-drawer-close=${()=>this.close()}>
      <div class="gen">
        <hud-coach-inline></hud-coach-inline>
        ${this.open?this.renderBody():o}
      </div>
      ${this.open&&this.phase==="doc"&&this.doc&&!this.editing?this.renderDocFoot(this.doc):o}
      ${this.open&&(this.phase==="form"||this.phase==="doc"&&!this.doc)?this.renderFormFoot():o}
    </hud-drawer>`}};x.styles=[V,Ye,Ce,I`
      :host {
        display: contents;
      }
      .gen {
        display: grid;
        gap: var(--sp-3);
      }
      p {
        margin: 0;
      }
      .hint {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /*
       * Round 11 (Y6): the panel sits in the top layer during a tutorial, above the coach mark's
       * spotlight ring, so the step's control (marked by the coach mark) is ringed here instead.
       */
      [data-tutorial-spot] {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }
      /* Icons are decoration: a hit lands on the button itself (the tutorials' coach-mark probe). */
      .btn sl-icon {
        pointer-events: none;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .progress {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .progress-head {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        font-weight: var(--fw-strong);
      }
      .elapsed {
        margin-left: auto;
        color: var(--muted);
        font-size: var(--fs-sm);
        font-variant-numeric: tabular-nums;
      }
      ol.steps {
        display: grid;
        gap: var(--sp-1);
        margin: 0;
        padding: 0;
        list-style: none;
        font-size: var(--fs-sm);
      }
      ol.steps li {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        color: var(--muted);
      }
      ol.steps li.current {
        color: var(--text);
      }
      /* p2-15: every step marker sits in the same 1em box (a tick, the one spinner, an hourglass). */
      ol.steps li .ico {
        display: inline-grid;
        place-items: center;
        flex: none;
        width: 1em;
        height: 1em;
      }
      ol.steps li.done .ico {
        color: var(--ok);
      }
      /* p2-10: the draft's actions, slotted into the drawer's sticky footer (it lays out its slot). */
      .gen-foot {
        display: grid;
        flex: 1 1 100%;
        gap: var(--sp-2);
      }
      .gen-foot .more {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        align-items: center;
        gap: var(--sp-2);
      }
      /* q2-2 (polish F2): the secondary actions wrap as a group; Edit and Approve never part. */
      .gen-foot .sec,
      .gen-foot .pri {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
      }
      .gen-foot .sec {
        flex-wrap: wrap;
        justify-content: flex-end;
      }
      .gen-foot .pri {
        flex-wrap: nowrap;
      }
      /* add-documents-library: at phone width Copy takes its own row, so More, Edit and Approve keep one. */
      .gen-foot .copy-row {
        display: flex;
        justify-content: flex-end;
      }
      /* q7-8 (polish F2): the form's actions in the footer, the primary last on the right. */
      .gen-foot.form-foot {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        align-items: center;
      }
      /* q2-4 (polish F2): scrolled to the top, the panel keeps the drawer body's padding above it. */
      .gen {
        scroll-margin-block-start: var(--sp-4);
      }
      /* A confirm (app-wide standard): the question, then Cancel/Keep, then the action, last on the right. */
      .confirm-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: var(--sp-2);
      }
      .confirm-row .q {
        flex-basis: 100%;
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
      }
      .status-line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        border-radius: var(--radius);
      }
      /* Focused when a draft opens (round 12, a5-3): a ring for keyboard users, none after a click. */
      .status-line:focus {
        outline: none;
      }
      .status-line:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .draft-banner {
        padding: var(--sp-2) var(--sp-3);
        border: 1px dashed var(--accent);
        border-radius: var(--radius);
        color: var(--text);
        font-size: var(--fs-sm);
      }
      .body {
        margin: 0;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font: var(--fs-md) / var(--lh) var(--font);
      }
      .body.draft {
        border-style: dashed;
      }
      h3.panel-title {
        margin-bottom: var(--sp-2);
      }
      ul.items {
        display: grid;
        gap: var(--sp-1);
        margin: 0;
        padding: 0;
        list-style: none;
        font-size: var(--fs-sm);
      }
      /* p2-14: the status chip in one column, the question (and its note) in the other. */
      ul.items li {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        align-items: start;
        gap: var(--sp-1) var(--sp-2);
      }
      ul.items li .note {
        grid-column: 2;
      }
      /* no-hidden-text D3: a URL in a question breaks inside the drawer. */
      ul.items li > span {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
      }
      .note {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .confirm {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: 1px solid rgb(var(--bad-rgb) / 0.6);
        border-radius: var(--radius);
        background: rgb(var(--bad-rgb) / 0.08);
      }
    `];_([R({attribute:!1})],x.prototype,"app",2);_([R()],x.prototype,"kind",2);_([R({type:Boolean})],x.prototype,"open",2);_([d()],x.prototype,"phase",2);_([d()],x.prototype,"doc",2);_([d()],x.prototype,"job",2);_([d()],x.prototype,"polish",2);_([d()],x.prototype,"questions",2);_([d()],x.prototype,"questionsError",2);_([d()],x.prototype,"failure",2);_([d()],x.prototype,"editError",2);_([d()],x.prototype,"loadError",2);_([d()],x.prototype,"note",2);_([d()],x.prototype,"editing",2);_([d()],x.prototype,"editText",2);_([d()],x.prototype,"confirmReplace",2);_([d()],x.prototype,"confirmApprove",2);_([d()],x.prototype,"clientElapsed",2);_([d()],x.prototype,"narrow",2);x=_([W("hud-generator")],x);const ss={profile:"Profile",resume:"Resume",cover_letter:"Approved cover letter",approved_answer:"Approved answer",draft_answer:"Draft answer: review it",preference:"Preferences",you:"You",browser:"Changed in the browser",needs_you:"Needs you",skipped:"Skipped",declined:"Declined to self-identify",claude_draft:"Drafted by Claude: review"};function qi(e){return e.source==="draft_answer"&&e.status==="filled"?"Draft answer: reviewed":e.source==="claude_draft"&&e.status==="filled"?"Drafted by Claude: reviewed":e.source==="browser"?`Changed in ${F()}`:ss[e.source]??e.source}const Fi=new Set(["profile","resume","cover_letter","approved_answer","preference"]);function Pi(e){return e.status==="fill_failed"||e.status==="site_error"||(e.source==="draft_answer"||e.source==="claude_draft")&&e.status!=="filled"||e.source==="needs_you"&&e.status!=="skipped"?"warn":Fi.has(e.source)?"ok":"neutral"}function Oi(e){const t=[];return e.claude==="mapped"&&t.push({text:"Matched by Claude",tone:"neutral",tip:`Claude recognised this field. The value comes from: ${ss[e.source]??e.source}.`}),e.claude==="drafted"&&e.source!=="claude_draft"&&t.push({text:"Answered by Claude",tone:"neutral",tip:"Claude answered from a quote in your profile. Check it before you submit."}),e.by_setting&&t.push({text:"Filled: your setting allows it",tone:"info",tip:`"Let Claude fill every field" is on in Settings → Preferences. Change this value here if it isn't right.`}),t}function Li(e){return e.control!=="file"&&e.control!=="unknown"&&!e.locked}function zi(e){return(e.source==="draft_answer"||e.source==="claude_draft")&&e.status==="needs_review"&&!!e.value}function Ii(e){const t=e.claude;return!t?.connected||!t.asked&&!t.failed?null:t.failed?{text:"Claude couldn't help this time",tip:`Those fields keep what Bullmastiff found on its own. Fill the rest here or in ${F()}.`}:{text:`Claude read ${t.asked} field${t.asked===1?"":"s"}`,tip:"Claude saw a masked summary of your profile and the field labels, never your email or phone. Values it matched come from your profile or answers; anything it drafted needs your review."}}function Ni(e){const t=e.trail??[];return t.length?{text:`Found the form in ${t.length} step${t.length===1?"":"s"}`,tip:t.map((s,i)=>`${i+1}. ${s.text}${s.why?` (Claude: ${s.why})`:""}`).join(" · ")}:null}const Bi={about:"About you",links:"Links",documents:"Documents",questions:"Questions",eligibility:"Eligibility and pay",self_id:"Voluntary self-identification",unrecognised:"Not recognised"},Mi=["about","links","documents","questions","eligibility","self_id","unrecognised"];function Hi(e){return Mi.map(t=>({group:t,label:Bi[t],fields:e.filter(s=>s.group===t)})).filter(t=>t.fields.length)}function Ui(e){return`${e.counts.filled} filled · ${e.blocking.length} need you · ${e.counts.skipped} skipped`}function Gi(e){return`${e} field(s) need you before you can submit.`}function Qe(e,t=Date.now()){const s=(e.cooldown_until_ms??0)-t;return s>0?Math.ceil(s/1e3):0}function _t(e){return e.state!=="review"||e.blocking.length>0||!!e.captcha_waiting}function Oe(e,t=Date.now()){if(e.blocking.length)return Gi(e.blocking.length);if(e.captcha_waiting)return`Complete the CAPTCHA in ${U()} first.`;const s=Qe(e,t);return s?`You can submit again in ${s} s.`:"Nothing is sent until you press this."}function Vi(e){return!!e.handoff&&!e.handoff.submit_clicked&&(e.handoff.reason==="captcha"||e.handoff.reason==="bot_check")}function is(e){switch(e){case"detecting":return"starting";case"opening":return"opening the listing";case"filling":return"filling";case"review":return"ready to submit";case"needs_input":return"needs you";case"handoff":return`waiting for you in ${F()}`;case"submitting":return"sending";case"submitted":return"sent";case"failed":return"failed";default:return"cancelled"}}function Wi(e){const t=e.progress?.total??0,s=[`Starting ${F()}`,"Opening the listing","Reading the form",t?`Filling ${t} fields`:"Filling the fields","Submitting"];let i;return e.state==="detecting"?i=0:e.state==="opening"?i=1:e.state==="filling"?i=e.progress?3:2:e.state==="submitting"?i=4:i=5,s.map((a,n)=>({name:a,state:n<i?"done":n===i?"current":"pending"}))}function ee(e){return new Date(e).toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric"})}function Ki(e,t){return`You may have already applied to ${e} on ${ee(t)}.`}const Ji=new Set(["submitted","failed","cancelled"]);function ue(e){return!!e&&(!Ji.has(e.state)||!!e.result?.needs_mark_applied)}const Qi="This site's terms don't allow automated forms. Use Copy details instead.";function Et(e,t,s,i,a=!1){if(i&&i.app_id===e.id&&ue(i))return{mode:"show",enabled:!0,text:`Show auto-apply (${is(i.state)})`};if((!s||!t)&&a)return{mode:"disabled",enabled:!1,text:"Auto-apply: couldn't check. Open the menu again to retry"};if(!s||!t)return{mode:"disabled",enabled:!1,text:"Auto-apply: checking…"};const n=y=>({mode:"disabled",enabled:!1,text:`Auto-apply: ${y}`});if(t.reason==="no_listing_url")return n("needs a job link");if(t.reason==="portal_forbids_automation")return{...n("not allowed on this site"),note:Qi};if(!t.supported)return n("not available for this site");if(!s.browser.available)return n("no supported browser found");const l=t.last_attempt;if(l?.state==="submitted"&&(t.maybe_applied?.by!=="you_in_brave"||e.status!=="generated"))return n(`already sent on ${ee(l.submitted_ms??l.started_ms)}`);if(ue(i)&&i.app_id!==e.id||s.active_session_id&&s.active_session_id!==i?.session_id)return n("another application is in progress");const h=`Auto-apply on ${t.ats==="generic"||!t.ats_label?"this site":t.ats_label}`;return t.maybe_applied?{mode:"reapply",enabled:!0,text:h}:{mode:"start",enabled:!0,text:h}}const Yi={no_confirmation:"No confirmation seen: check if it was sent",page_changed:"Failed: the page kept changing",page_unreadable:"Failed: the page couldn't be read"};function Xi(e){return e==="browser_not_responding"?`Failed: ${F()} stopped responding`:e==="browser_error"?`Failed: ${F()} refused a step`:Yi[e]}function Zi(e,t,s){return e==="submitted"?t==="you_in_brave"?`Sent by you in ${F()}`:"Sent":e==="failed"?Xi(s??"")??"Failed":e==="cancelled"?s==="expired"?"Stopped: it waited too long":"Cancelled":is(e)}function ea(e){if(e.page_line)return e.page_line;const t=e.pages_done??0;return t?`${t+1} pages read`:null}var ta=Object.defineProperty,sa=Object.getOwnPropertyDescriptor,q=(e,t,s,i)=>{for(var a=i>1?void 0:i?sa(t,s):t,n=e.length-1,l;n>=0;n--)(l=e[n])&&(a=(i?l(t,s,a):l(a))||a);return i&&a&&ta(t,s,a),a};const Ct=160,At="Remove that claim, or add it to your profile first if it is true.",ia=new Set(["submitted","failed","cancelled"]),ge=new Set(["detecting","opening","filling","submitting"]);let D=class extends te{constructor(){super(...arguments),this.open=!1,this.live=new _e(this,we),this.browserNamed=new _e(this,ms),this.phase="idle",this.pending=null,this.startError=null,this.editing=null,this.rowErrors={},this.busy=null,this.note="",this.actionError=null,this.approving=null,this.braveClosed=!1,this.now=Date.now(),this.origin="menu",this.tick=null,this.lastState="",this.lastSiteErrors="",this.signalled="",this.escEditing=e=>{if(e.key!=="Escape"||!this.open||!this.editing&&!this.approving||e.composedPath().some(s=>s instanceof HTMLElement&&s.localName==="sl-select"&&s.hasAttribute("open")))return;e.preventDefault(),e.stopPropagation();const t=this.editing?.id??this.approving;this.editing=null,this.approving=null,t&&this.focusRow(t)}}get snap(){const e=this.live.value;return!e||this.pending&&e.app_id!==this.pending.appId?null:e}connectedCallback(){super.connectedCallback(),this.addEventListener("keydown",this.escEditing,!0),this.tick=setInterval(()=>{const e=this.snap;this.open&&e&&(ge.has(e.state)||(e.cooldown_until_ms??0)>Date.now()-1e3)&&(this.now=Date.now())},500)}disconnectedCallback(){super.disconnectedCallback(),this.removeEventListener("keydown",this.escEditing,!0),this.tick&&clearInterval(this.tick),this.tick=null}start(e,t){if(this.reset(),this.origin="menu",this.pending={appId:e.id,job:e.job,company:t?.company??e.job,atsLabel:t?.ats_label??null,targetHost:t?.target_host??null,employer:t?.employer??null,maybe:t?.maybe_applied??null},this.open=!0,this.pending.maybe){this.phase="reapply",this.focusSoon('[data-testid="apply-reapply-cancel"]');return}this.doStart(!1)}show(e="menu"){const t=we.get();t&&(bs(),this.reset(),this.origin=e,this.pending={appId:t.app_id,job:t.job,company:t.company,atsLabel:t.ats_label,targetHost:t.target_host,employer:t.employer,maybe:null},this.phase="session",this.open=!0,this.lastState="")}dismiss(){this.reset(),this.pending=null,this.phase="idle",this.open=!1}reset(){this.editing=null,this.rowErrors={},this.busy=null,this.note="",this.actionError=null,this.approving=null,this.braveClosed=!1,this.startError=null,this.signalled="",this.lastSiteErrors=""}close(e="user"){if(!this.open)return;this.open=!1,this.editing=null,this.approving=null;const t=this.snap;e==="user"&&t&&ue(t)&&!t.result?.needs_mark_applied&&(f(ge.has(t.state)?`Auto-apply is still ${t.state==="submitting"?"sending":"working"}. Follow it in Activity.`:"Auto-apply is still waiting. Open it from Activity."),$.active.get()||Y(L.activityOpen)),this.dispatchEvent(new CustomEvent("hud-apply-close",{detail:{origin:this.origin},bubbles:!0,composed:!0}))}async doStart(e){const t=this.pending;if(!(!t||this.busy==="start")){this.busy="start",this.phase="starting",this.focusSoon('[data-testid="apply-progress-head"]'),this.startError=null,f("Starting auto-apply…");try{const s=await b.apply.start(t.appId,e?{confirm:!0}:{});if(this.pending!==t)return;k.track(s),this.phase="session",this.lastState="",this.busy=null}catch(s){if(this.busy=null,this.pending!==t||T(s))return;const i=s instanceof A?s:null;if(i?.code==="maybe_applied"){const a=Number(i.body?.at_ms??Date.now()),n=i.body?.by==="you_in_brave"?"you_in_brave":"app";this.pending={...t,company:String(i.body?.company??t.company),maybe:{at_ms:a,by:n}},this.phase="reapply",this.focusSoon('[data-testid="apply-reapply-cancel"]');return}if(i?.code==="apply_busy"&&we.get())this.startError={message:"Another application is in progress. Finish or cancel it first.",retryable:!1,showActive:!0};else{const a=s instanceof Error?s.message:String(s);this.startError={message:a,retryable:!!i&&(i.retryable||i.code==="browser_unavailable"||i.code==="internal")}}this.phase="start-error",this.focusSoon(this.startError.showActive?'[data-testid="apply-show-active"]':'[data-testid="apply-start-error"]')}}}focusSoon(e){const t=()=>{const s=this.renderRoot.querySelector(e);return s?.localName==="hud-error"?s.hasAttribute("no-retry")?(s.tabIndex=-1,s.focus()):s.focusRetry():s?.focus(),s};this.updateComplete.then(()=>requestAnimationFrame(()=>{const s=t();s&&this.renderRoot.activeElement!==s&&s.closest('[slot="footer"]')&&this.renderRoot.querySelector("hud-drawer")?.updateComplete?.then(()=>requestAnimationFrame(()=>t()))}))}focusRow(e){this.updateComplete.then(()=>{const t=this.renderRoot.querySelector(`[data-testid="apply-field"][data-field-id="${CSS.escape(e)}"]`),s=t?.querySelector('[data-testid="apply-edit-input"]')??t?.querySelector(".row-actions button, .row-actions a");s?.focus(),s||t?.querySelector("button")?.focus()})}focusFirstBlocking(){const e=this.snap,t=e?.blocking[0]?.field_id??e?.fields.find(s=>s.blocking)?.id;t&&this.focusRow(t)}updated(e){super.updated(e);const t=this.snap;if(!this.open||this.phase!=="session"||!t)return;const s=`${t.session_id}:${t.state}`;if(s!==this.lastState){const a=this.lastState;this.lastState=s,this.onState(t,a===""||!a.endsWith(":review")&&!a.endsWith(":needs_input"))}const i=t.site_errors.map(a=>`${a.field_id}:${a.message}`).join("|");if(i&&i!==this.lastSiteErrors){this.lastSiteErrors=i;const a=t.site_errors.find(n=>n.field_id)?.field_id;a&&this.focusRow(a)}else i||(this.lastSiteErrors="")}onState(e,t){switch(e.state){case"review":case"needs_input":t&&(e.site_errors.length||this.updateComplete.then(()=>this.renderRoot.querySelector('[data-testid="apply-summary"]')?.focus({preventScroll:!0}))),this.signalOnce(`${e.session_id}:review`,()=>v("apply:review"));break;case"handoff":this.focusSoon('[data-testid="apply-continue"]');break;case"submitted":f(this.successHeading(e)),this.focusSoon(e.result?.needs_mark_applied?'[data-testid="apply-mark-applied"]':'[data-testid="apply-done"]'),this.signalOnce(`${e.session_id}:submitted`,()=>v("apply:submitted"));break;case"failed":this.focusSoon('[data-testid="apply-error"]');break;case"cancelled":this.focusSoon('[data-testid="apply-start-again"]');break;case"submitting":this.focusSoon('[data-testid="apply-sending"]');break}}signalOnce(e,t){this.signalled.includes(`|${e}|`)||(this.signalled+=`|${e}|`,this.updateComplete.then(t))}failAction(e,t){T(e)||(this.actionError={message:e instanceof Error?e.message:String(e),retry:t})}async onConflict(e){return e.code==="form_changed"&&e.body?.session?(k.apply(e.body.session),this.note=`Some values were changed in ${U()}. Check them, then press Submit again.`,f(this.note),!0):e.code==="rev_conflict"||e.code==="bad_state"||e.code==="blocked_fields"||e.code==="captcha_waiting"||e.code==="cooldown"?(await k.refresh(),e.code==="rev_conflict"?this.note="The form changed since you looked at it. Check it, then press Submit again.":e.code==="cooldown"&&(this.note=""),f(this.note||e.message),e.code==="blocked_fields"&&this.focusFirstBlocking(),!0):!1}async submit(){if(this.busy)return;const e=this.snap;if(!e)return;const t=e.review_rev;this.busy="submit",await k.settled();const s=this.snap;if(!s){this.busy=null;return}if(s.review_rev!==t){this.busy=null,this.note="The form changed since you looked at it. Check it, then press Submit again.",f(this.note);return}if(_t(s)){this.busy=null,f(Oe(s,Date.now())),this.focusFirstBlocking();return}if(Qe(s,Date.now())){this.busy=null,f(Oe(s,Date.now()));return}this.note="",this.actionError=null;try{const i=await b.apply.submit(s.session_id,s.review_rev);k.apply(i)}catch(i){i instanceof A&&await this.onConflict(i)||this.failAction(i,()=>{k.refresh().then(a=>{a&&(a.state==="review"||a.state==="needs_input")&&a.session_id===s.session_id&&!a.handoff?.submit_clicked?(this.note="Nothing was sent. Press Submit again when you are ready.",this.focusSoon('[data-testid="apply-submit"]')):!a||a.state===s.state?this.note=`Couldn't check whether it was sent. Look at ${U()} before you press Submit again.`:this.note="",this.note&&f(this.note)})})}finally{this.busy=null}}async cancel(){const e=this.snap;if(!(!e||this.busy==="cancel")){this.busy="cancel",this.actionError=null;try{const t=await b.apply.cancel(e.session_id);k.apply(t);const s="Auto-apply cancelled. Nothing was sent.";S.show({message:s,variant:"ok",key:"apply-cancel"}),f(s),this.close("quiet")}catch(t){t instanceof A&&t.code==="too_late"?(this.note="It's being sent: it can't be cancelled now.",f(this.note),await k.refresh()):t instanceof A&&t.code==="bad_state"?await k.refresh():this.failAction(t,()=>{this.cancel()})}finally{this.busy=null}}}async closeBrave(){const e=this.snap;if(e){this.busy="close-brave";try{k.apply(await b.apply.cancel(e.session_id)),this.braveClosed=!0,f(`${Te()} is closed.`)}catch(t){t instanceof A&&t.code==="bad_state"?this.braveClosed=!0:this.failAction(t,()=>{this.closeBrave()})}finally{this.busy=null}}}async rescan(){const e=this.snap;if(!(!e||this.busy)){this.busy="rescan",this.note="",this.actionError=null;try{k.apply(await b.apply.rescan(e.session_id)),this.snap?.state==="handoff"&&(this.note=`Still waiting: finish in ${U()}, then press Continue.`,f(this.note))}catch(t){t instanceof A&&t.code==="cooldown"?(this.note="Checked a moment ago. Try again in a few seconds.",f(this.note)):t instanceof A&&await this.onConflict(t)||this.failAction(t,()=>{this.rescan()})}finally{this.busy=null}}}async showBrave(){const e=this.snap;if(e)try{await b.apply.focus(e.session_id),f(`${at()} is in front.`)}catch(t){t instanceof A&&t.code==="bad_state"?(this.note=`${Te()} is closed.`,f(this.note)):this.failAction(t,()=>{this.showBrave()})}}async markApplied(){const e=this.snap;if(!(!e||this.busy)){this.busy="mark",this.actionError=null;try{k.apply(await b.apply.markApplied(e.session_id)),f("Marked Applied in your Pipeline."),Y(L.appsChanged),this.focusSoon('[data-testid="apply-done"]')}catch(t){t instanceof A&&t.code==="bad_state"?await k.refresh():this.failAction(t,()=>{this.markApplied()})}finally{this.busy=null}}}done(){const e=this.snap;this.close("quiet"),e&&!ue(e)&&k.clear(),this.updateComplete.then(()=>v("apply:closed"))}retryStart(){const e=this.snap,t=this.pending??(e?{appId:e.app_id,job:e.job,company:e.company,atsLabel:e.ats_label,targetHost:e.target_host,employer:e.employer,maybe:null}:null);t&&(this.reset(),this.pending=t,this.doStart(!1))}async override(e,t,s,i=!1){const a=this.snap;if(!a||this.busy)return;this.busy=`row:${e.id}`,this.actionError=null;const n={...this.rowErrors};delete n[e.id],this.rowErrors=n;const l={field_id:e.id,action:t};s!==void 0&&(l.value=s),i&&(l.save_to_defaults=!0);try{const c=await b.apply.overrides(a.session_id,{review_rev:a.review_rev,overrides:[l]});k.apply(c),this.editing=null,this.note="";const h=e.label||"the field";t==="set"?(f(`Saved ${h}.${i?" Also saved for next time in Preferences.":""}`),this.updateComplete.then(()=>v("apply:field-set"))):t==="accept_draft"?(f(`Using the draft answer for ${h}.`),this.updateComplete.then(()=>v("apply:draft-accepted"))):t==="decline"?f(`Declined to self-identify: ${h}.`):t==="skip"?f(`Skipped ${h}.`):f(`Checked ${h} again.`),this.focusRow(e.id)}catch(c){if(c instanceof A&&c.code==="fact_guard"){const h=String(c.body?.problem??c.message).replace(/[.\s]+$/,"");this.rowErrors={...this.rowErrors,[e.id]:`${h}. ${At}`},f(`${h}. ${At}`),this.focusRow(e.id)}else if(c instanceof A&&(c.code==="invalid_override"||c.code==="required_field")){const h=c.body?.errors?.[0]?.message;this.rowErrors={...this.rowErrors,[e.id]:h||c.message},f(h||c.message),this.focusRow(e.id)}else c instanceof A&&await this.onConflict(c)||this.failAction(c,()=>{this.override(e,t,s,i)})}finally{this.busy=null}}async approveCover(e){if(!(!e.draft_doc_id||e.draft_version==null||this.busy)){this.busy=`approve:${e.id}`;try{await b.documents.approve(e.draft_doc_id,e.draft_version),this.approving=null,this.busy=null,f("Cover letter approved."),await this.override(e,"reload")}catch(t){this.busy=null,this.rowErrors={...this.rowErrors,[e.id]:t instanceof Error?t.message:String(t)}}}}startEdit(e){this.approving=null,this.editing={id:e.id,value:e.control==="checkbox"?e.value==="true"?"true":"false":e.value,saveDefault:!1},this.focusRow(e.id)}successHeading(e){return $.active.get()||e.result?.warnings.some(t=>/^Tutorial/.test(t))?"Submitted (tutorial: nothing was sent)":e.result?.submitted_by==="you_in_brave"?`You sent it in ${F()}`:`Application sent to ${e.company}`}renderStrip(e){const t=this.pending,s=e?.ats_label??t?.atsLabel,i=e?.target_host??t?.targetHost,a=e?.employer??t?.employer;if(!s&&!i)return o;const n=e&&["review","needs_input","handoff"].includes(e.state),l=e&&!ia.has(e.state)&&!this.braveClosed;return r`<div class="strip" data-testid="apply-strip" data-tutorial="apply-card">
      ${s?r`<hud-chip tone="accent">${s}</hud-chip>`:o}
      ${i?r`<span class="host">Your details go only to <b>${i}${a?`/${a}`:""}</b></span>`:o}
      ${l||e?.state==="failed"&&!this.braveClosed?r`<button type="button" class="btn sm" data-testid="apply-show-browser" @click=${()=>{this.showBrave()}}><sl-icon name="window" aria-hidden="true"></sl-icon>Show in ${F()}</button>`:o}
      ${n?r`<button type="button" class="btn sm ghost" data-testid="apply-recheck" aria-busy=${this.busy==="rescan"?"true":"false"} @click=${()=>{this.rescan()}}>
            ${this.busy==="rescan"?r`<span class="spin" aria-hidden="true"></span>Checking…`:r`<sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Re-check the form`}
          </button>`:o}
    </div>`}renderDemoForm(e){return!$.active.get()||!e?o:r`<section class="demo-form" data-testid="apply-demo-form" aria-label="Demo form">
      <p class="note">Tutorial · a demo listing on a fictional ATS: no browser was opened.</p>
      ${e.fields.length?r`<dl>
            ${e.fields.map(t=>r`<dt>${t.label}</dt><dd>${this.displayValue(t)||"—"}</dd>`)}
          </dl>`:o}
    </section>`}renderProgress(e){const t=Wi(e??{state:"detecting",progress:null}),s=e?.started_ms??this.now,i=e?.state==="submitting";return r`<div class="progress" data-testid="apply-progress" role="status" aria-live="polite" aria-busy="true">
      <div class="progress-head" tabindex="-1" data-testid="apply-progress-head">
        <span>${i?`Sending to ${e?.company??""}…`:e?.step||"Starting auto-apply…"}</span>
        <span class="elapsed" aria-hidden="true">${Mt(Math.max(0,this.now-s))}</span>
      </div>
      <ol class="steps" aria-label="Steps">
        ${t.map(a=>r`<li class=${a.state}>
            <span class="ico" aria-hidden="true">${a.state==="done"?r`<sl-icon name="check2"></sl-icon>`:a.state==="current"?r`<span class="spin"></span>`:r`<sl-icon name="hourglass-split"></sl-icon>`}</span>
            <span>${a.name}${a.state==="done"?" (done)":a.state==="current"?" (now)":""}</span>
          </li>`)}
      </ol>
      <p class="hint">Watch it fill in ${U()}. Nothing is sent until you press Submit.</p>
      <div class="actions">
        ${i?r`<span class="sending" data-testid="apply-sending" tabindex="-1"><span class="spin" aria-hidden="true"></span>Sending… you can't cancel now</span>`:r`<button type="button" class="btn ghost danger" data-testid="apply-cancel" aria-busy=${this.busy==="cancel"?"true":"false"} ?disabled=${!e||this.busy==="cancel"} @click=${()=>{this.cancel()}}>
              <sl-icon name="stop-fill" aria-hidden="true"></sl-icon>Cancel
            </button>`}
      </div>
    </div>`}displayValue(e){return e.value?e.control==="checkbox"?e.value==="true"?"Ticked":"Not ticked":e.options?.length?e.options.find(t=>t.value===e.value)?.label??e.value:e.value:""}renderValue(e){const t=this.displayValue(e);return t?t.length<=Ct?r`<span class="one" title=${t}>${t}</span>`:r`<span class="one">${t.slice(0,Ct)}…</span>
      <details class="disclosure more"><summary>Show all</summary><p>${t}</p></details>`:r`<span class="empty">Empty</span>`}renderEditor(e,t){const s=`apply-err-${e.id}`,i=this.rowErrors[e.id],a=`apply-in-${e.id}`,n=m=>this.editing={...this.editing??t,value:m},l={invalid:i?"true":"false",describedby:i?s:o},c=e.options?.filter(m=>m.value!=="")??[];let h;if(e.control==="checkbox")h=r`<label class="check-row"
        ><input type="checkbox" class="check" id=${a} data-testid="apply-edit-input" .checked=${t.value==="true"} aria-invalid=${l.invalid} aria-describedby=${l.describedby}
          @change=${m=>n(m.target.checked?"true":"false")} />
        Tick it on the form</label>`;else if(c.length>4)h=r`<sl-select hoist id=${a} data-testid="apply-edit-input" label=${e.label} .value=${t.value} help-text=${i??""} aria-invalid=${l.invalid}
        @sl-change=${m=>n(String(m.target.value))}>
        ${c.map(m=>r`<sl-option value=${m.value}>${m.label}</sl-option>`)}
      </sl-select>`;else if(c.length)h=r`<sl-radio-group id=${a} data-testid="apply-edit-input" label=${e.label} name=${a} .value=${t.value} help-text=${i??""}
        @sl-change=${m=>n(String(m.target.value))}>
        ${c.map(m=>r`<sl-radio value=${m.value}>${m.label}</sl-radio>`)}
      </sl-radio-group>`;else if(e.control==="textarea"||e.key==="custom_question"||e.key==="cover_letter_text")h=r`<label class="field-label" for=${a}>${e.label}</label>
        <textarea id=${a} class="field-input" data-size="sm" data-testid="apply-edit-input" maxlength=${e.max_length??o} aria-invalid=${l.invalid} aria-describedby=${l.describedby}
          .value=${t.value} @input=${m=>n(m.target.value)}></textarea>`;else{const m=e.control==="email"||e.control==="tel"||e.control==="url"||e.control==="number"||e.control==="date"?e.control:"text";h=r`<label class="field-label" for=${a}>${e.label}</label>
        <input id=${a} class="field-input" type=${m} data-testid="apply-edit-input" maxlength=${e.max_length??o} aria-invalid=${l.invalid} aria-describedby=${l.describedby}
          .value=${t.value} @input=${w=>n(w.target.value)}
          @keydown=${w=>{w.key==="Enter"&&(w.preventDefault(),this.override(e,"set",this.editing?.value??t.value,this.editing?.saveDefault??t.saveDefault))}} />`}const y=this.busy===`row:${e.id}`;return r`<div class="editor field">
      ${h}
      ${e.can_save_default?r`<label class="check-row"
            ><input type="checkbox" class="check" data-testid="apply-save-default" .checked=${t.saveDefault} @change=${m=>this.editing={...this.editing??t,saveDefault:m.target.checked}} />
            Save for next time in Preferences</label>`:o}
      ${i?r`<p class="field-error" id=${s} role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${i}</p>`:o}
      <div class="actions">
        <button type="button" class="btn sm" data-testid="apply-edit-save" aria-busy=${y?"true":"false"} @click=${()=>{this.override(e,"set",this.editing?.value??t.value,this.editing?.saveDefault??t.saveDefault)}}>
          ${y?r`<span class="spin" aria-hidden="true"></span>Saving…`:"Save"}
        </button>
        <button type="button" class="btn sm ghost" data-testid="apply-edit-cancel" @click=${()=>{this.editing=null,this.focusRow(e.id)}}>Cancel</button>
      </div>
    </div>`}renderRow(e,t){const s=this.editing?.id===e.id?this.editing:null,i=Li(e),a=zi(e),n=Oi(e),l=(e.key==="cover_letter_file"||e.key==="cover_letter_text")&&!!e.draft_doc_id&&e.status==="needs_input",c=qi(e),h=this.rowErrors[e.id],y=e.site_error,m=e.label||"This field",w=this.busy===`row:${e.id}`;return r`<li class="row" data-testid="apply-field" data-field-id=${e.id} data-field-key=${e.key} data-blocking=${e.blocking?"true":"false"}>
      <span class="label">${m}${e.required?r`<span class="req">Required</span>`:o}</span>
      <span class="value">${this.renderValue(e)}</span>
      <hud-chip data-testid="apply-field-source" tone=${Pi(e)}>${c}</hud-chip>
      ${n.length?r`<span class="marks">${n.map(g=>r`<span class="mark ${g.tone}" data-testid="apply-field-mark">${g.text}${g.tip?r`<hud-info-tip label="About: ${g.text}" text=${g.tip}></hud-info-tip>`:o}</span>`)}</span>`:o}
      ${e.blocking&&c!=="Needs you"?r`<span class="needs"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Needs you</span>`:o}
      ${e.note?r`<p class="row-note note">${e.note}</p>`:o}
      ${y?r`<p class="field-error">${y}</p>`:o}
      ${h&&!s?r`<p class="field-error" role="alert">${h}</p>`:o}
      ${s?this.renderEditor(e,s):this.approving===e.id?r`<div class="confirm-row row-actions" role="group" aria-labelledby="apply-approve-q-${e.id}">
              <span class="q" id="apply-approve-q-${e.id}">Approve this cover letter? It is used as it is.</span>
              <button type="button" class="btn ghost sm" @click=${()=>{this.approving=null,this.focusRow(e.id)}}>Cancel</button>
              <button type="button" class="btn sm success solid" data-testid="apply-approve-confirm" aria-busy=${this.busy===`approve:${e.id}`?"true":"false"} @click=${()=>{this.approveCover(e)}}>Approve</button>
            </div>`:r`<div class="row-actions">
              ${i?r`<button type="button" class="btn sm" data-testid="apply-edit" data-tutorial=${t===e.id?"apply-needs-you":o} aria-label="Edit: ${m}" ?disabled=${!!this.busy&&!w}
                    @click=${()=>this.startEdit(e)}><sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit</button>`:o}
              ${a?r`<button type="button" class="btn sm" data-testid="apply-accept-draft" data-tutorial="apply-accept-draft" aria-label="Use this answer: ${m}" aria-busy=${w?"true":"false"} ?disabled=${!!this.busy&&!w}
                    @click=${()=>{this.override(e,"accept_draft")}}>${w?r`<span class="spin" aria-hidden="true"></span>Saving…`:r`<sl-icon name="check2" aria-hidden="true"></sl-icon>Use this answer`}</button>`:o}
              ${e.can_decline&&!e.locked&&e.source!=="declined"?r`<button type="button" class="btn sm" data-testid="apply-decline" aria-label="Decline to self-identify: ${m}" ?disabled=${!!this.busy&&!w} @click=${()=>{this.override(e,"decline")}}>Decline to self-identify</button>`:o}
              ${l?r`<button type="button" class="btn sm" data-testid="apply-approve" @click=${()=>{this.approving=e.id,this.focusSoon(`[data-field-id="${CSS.escape(e.id)}"] [data-testid="apply-approve-confirm"]`)}}>Approve it</button>`:o}
              ${!e.required&&!e.locked&&e.status!=="skipped"&&e.source!=="declined"&&e.control!=="unknown"?r`<button type="button" class="btn sm ghost" data-testid="apply-skip" aria-label="Skip: ${m}" ?disabled=${!!this.busy&&!w} @click=${()=>{this.override(e,"skip")}}>Skip</button>`:o}
            </div>`}
    </li>`}renderFields(e){const t=Hi(e.fields),s=e.fields.find(i=>i.blocking&&i.source==="needs_you"&&i.control!=="file")?.id??e.fields.find(i=>i.blocking&&i.control!=="file")?.id??null;return r`<div class="card" data-testid="apply-fields">
      <p class="summary" data-testid="apply-summary" tabindex="-1">${Ui(e)}</p>
      ${this.renderClaude(e)}
      ${e.captcha_waiting?r`<div class="alert" data-testid="apply-captcha" role="alert">
            <p><b>This form has a CAPTCHA.</b> Complete it in ${U()} to unlock Submit.</p>
            <div class="actions"><button type="button" class="btn sm" data-testid="apply-captcha-show" @click=${()=>{this.showBrave()}}><sl-icon name="window" aria-hidden="true"></sl-icon>Show the CAPTCHA</button></div>
          </div>`:o}
      ${e.site_errors.length?r`<div class="alert bad" data-testid="apply-site-errors" role="alert">
            <p><b>The site asked for changes:</b></p>
            <ul>
              ${e.site_errors.map(i=>r`<li>${i.message}</li>`)}
            </ul>
          </div>`:o}
      ${t.map(i=>r`<section class="panel" aria-labelledby="apply-g-${i.group}">
          <h3 id="apply-g-${i.group}">${i.label}</h3>
          <ul class="rows">
            ${i.fields.map(a=>this.renderRow(a,s))}
          </ul>
        </section>`)}
    </div>`}renderClaude(e){const t=Ii(e),s=ea(e),i=Ni(e);return!t&&!s&&!i&&!e.fill_all?o:r`<p class="claude-line" data-testid="apply-claude-status">
      ${i?r`<span data-testid="apply-trail">${i.text}<hud-info-tip label="How it found the form" text=${i.tip}></hud-info-tip></span>`:o}
      ${t?r`<span class=${e.claude?.failed?"warn":"info"}><sl-icon name="stars" aria-hidden="true"></sl-icon>${t.text}<hud-info-tip label="About Claude's part" text=${t.tip}></hud-info-tip></span>`:o}
      ${s?r`<span data-testid="apply-pages">${s}<hud-info-tip label="About earlier pages" text=${`Fields from earlier pages are already in the form and can't be changed here. Go back in ${F()} to change them.`}></hud-info-tip></span>`:o}
      ${e.fill_all?r`<span class="info" data-testid="apply-fill-all-on">Fill every field: on</span>`:o}
    </p>`}renderHandoff(e){return r`<div class="alert" data-testid="apply-handoff" role="alert">
      ${e.handoff?.message?r`<p>${e.handoff.message}</p>`:o}
      <p class="note">${at()} is waiting for you. ${Vi(e)?"Auto-apply carries on when you're done.":"When you're done there, press Continue."}</p>
    </div>`}renderSubmitted(e){const t=e.result,s=t?.submitted_by!=="you_in_brave",i=e.ats_label;return r`<div class="success" data-testid="apply-success" data-tutorial-result>
      <h3><sl-icon name=${s?"check-circle":"person-check"} aria-hidden="true"></sl-icon>${this.successHeading(e)}</h3>
      ${t?r`<p class="note">${s?"Sent":"Seen"} at ${new Date(t.submitted_ms).toLocaleString()} on ${i}.</p>`:o}
      ${t?.needs_mark_applied?r`<p>It isn't marked Applied yet: Bullmastiff didn't send it, so it asks first.</p>`:o}
      ${t?.applied?r`<p data-testid="apply-marked">Marked Applied in your Pipeline</p>`:o}
      ${t?.warnings.filter(a=>!/^Tutorial/.test(a)).map(a=>r`<p class="note">${a}</p>`)}
    </div>
    ${t?.screenshot_url&&/^\/api\/apply\/attempts\/ap-[0-9]{13}-[0-9a-f]{6}\/screenshot$/.test(t.screenshot_url)?r`<div class="shot">
          <img data-testid="apply-screenshot" src=${t.screenshot_url} alt="Confirmation page from ${i}" />
          <a href=${t.screenshot_url} target="_blank" rel="noopener">Open full size<span class="sr"> (opens in a new tab)</span></a>
        </div>`:o}`}renderFailed(e){const t=e.error;return r`<hud-error
        data-testid="apply-error"
        heading="Auto-apply stopped"
        message=${t?.message??"Something went wrong."}
        ?no-retry=${!t?.retryable}
        retry-label="Start again"
        @hud-retry=${()=>this.retryStart()}
      ></hud-error>
      ${this.braveClosed?r`<p class="note">${Te()} is closed.</p>`:r`<div class="actions">
            <button type="button" class="btn" data-testid="apply-close-brave" aria-busy=${this.busy==="close-brave"?"true":"false"} @click=${()=>{this.closeBrave()}}>
              <sl-icon name="x-circle" aria-hidden="true"></sl-icon>Close ${F()}
            </button>
          </div>`}`}renderCancelled(e){const t=e.error?.code==="expired";return r`<hud-state kind="empty" data-testid="apply-cancelled" heading=${t?"Auto-apply stopped: it waited too long":"Auto-apply cancelled"} message="Nothing was sent.">
      <button slot="action" type="button" class="btn" data-testid="apply-start-again" @click=${()=>this.retryStart()}>Start again</button>
    </hud-state>`}renderBody(){const e=this.snap,t=this.pending;switch(this.phase){case"reapply":return t?.maybe?r`<div class="alert" data-testid="apply-reapply" role="alert">
              <p><b>${Ki(t.company,t.maybe.at_ms)}</b></p>
              <p class="note">${t.maybe.by==="you_in_brave"?`You sent this application in ${F()} during an earlier auto-apply.`:`Bullmastiff pressed Submit for it on ${ee(t.maybe.at_ms)}, and no confirmation was recorded.`} Check your email or the employer's site before you apply again.</p>
            </div>`:o;case"starting":return this.renderProgress(null);case"start-error":return r`<hud-error data-testid="apply-start-error" heading="Auto-apply didn't start" message=${this.startError?.message??""} ?no-retry=${!this.startError?.retryable} @hud-retry=${()=>{this.doStart(!1)}}></hud-error>
          ${this.startError?.showActive?r`<div class="actions"><button type="button" class="btn" data-testid="apply-show-active" @click=${()=>this.show(this.origin)}>Show the application in progress</button></div>`:o}`;case"session":break;default:return o}if(!e)return r`<hud-state kind="loading" heading="Loading auto-apply…"></hud-state>`;if(ge.has(e.state))return this.renderProgress(e);switch(e.state){case"review":case"needs_input":return this.renderFields(e);case"handoff":return this.renderHandoff(e);case"submitted":return this.renderSubmitted(e);case"failed":return this.renderFailed(e);default:return this.renderCancelled(e)}}renderFoot(){const e=this.snap;if(this.phase==="reapply"&&this.pending){const t=this.pending;return r`<div slot="footer" class="foot">
        <div class="confirm-row" role="group" aria-labelledby="apply-reapply-q">
          <span class="q" id="apply-reapply-q">Apply to ${t.company} again?</span>
          <button type="button" class="btn ghost" data-testid="apply-reapply-cancel" @click=${()=>this.close("quiet")}>Cancel</button>
          <button type="button" class="btn danger solid" data-testid="apply-reapply-confirm" aria-busy=${this.busy==="start"?"true":"false"} @click=${()=>{this.doStart(!0)}}>${this.busy==="start"?r`<span class="spin" aria-hidden="true"></span>Starting…`:"Apply again anyway"}</button>
        </div>
      </div>`}if(this.phase!=="session"||!e)return o;if(e.state==="review"||e.state==="needs_input"){const t=_t(e)||Qe(e,this.now)>0,s=this.busy==="submit";return r`<div slot="footer" class="foot">
        <div class="confirm-row" role="group" aria-labelledby="apply-q">
          <span class="q" id="apply-q">Submit this application to ${e.company}${e.ats==="generic"?"":` on ${e.ats_label}`}?</span>
          <button type="button" class="btn ghost danger" data-testid="apply-cancel" aria-busy=${this.busy==="cancel"?"true":"false"} @click=${()=>{this.cancel()}}>Cancel</button>
          <button
            type="button"
            class="btn success solid"
            data-testid="apply-submit"
            data-tutorial="apply-submit"
            aria-disabled=${t?"true":"false"}
            aria-busy=${s?"true":"false"}
            aria-describedby="apply-submit-reason"
            @click=${()=>{this.submit()}}
          >${s?r`<span class="spin" aria-hidden="true"></span>Sending…`:e.submit_label||`Submit application to ${e.company}`}</button>
        </div>
        <p class="hint" id="apply-submit-reason" data-testid="apply-submit-reason">${Oe(e,this.now)}</p>
        ${this.note?r`<p class="note" data-testid="apply-note" role="status">${this.note}</p>`:o}
        ${this.renderActionError()}
      </div>`}return e.state==="handoff"?r`<div slot="footer" class="foot">
        <div class="confirm-row" role="group" aria-labelledby="apply-handoff-q">
          <span class="q" id="apply-handoff-q">Done in ${U()}?</span>
          ${e.handoff?.submit_clicked?o:r`<button type="button" class="btn ghost danger" data-testid="apply-cancel" aria-busy=${this.busy==="cancel"?"true":"false"} @click=${()=>{this.cancel()}}>Cancel</button>`}
          <button type="button" class="btn primary" data-testid="apply-continue" aria-busy=${this.busy==="rescan"?"true":"false"} @click=${()=>{this.rescan()}}>${this.busy==="rescan"?r`<span class="spin" aria-hidden="true"></span>Checking…`:"Continue"}</button>
        </div>
        ${this.note?r`<p class="note" data-testid="apply-note" role="status">${this.note}</p>`:o}
        ${this.renderActionError()}
      </div>`:e.state==="submitted"?e.result?.needs_mark_applied?r`<div slot="footer" class="foot">
          <div class="confirm-row" role="group" aria-labelledby="apply-mark-q">
            <span class="q" id="apply-mark-q">Mark as Applied?</span>
            <button type="button" class="btn ghost" data-testid="apply-mark-not-now" @click=${()=>this.close("quiet")}>Not now</button>
            <button type="button" class="btn success solid" data-testid="apply-mark-applied" aria-busy=${this.busy==="mark"?"true":"false"} @click=${()=>{this.markApplied()}}>${this.busy==="mark"?r`<span class="spin" aria-hidden="true"></span>Marking…`:"Mark as Applied"}</button>
          </div>
          ${this.renderActionError()}
        </div>`:r`<div slot="footer" class="foot">
        <div class="end">
          ${$.active.get()?o:r`<a class="btn" data-testid="apply-open-pipeline" href="#pipeline" @click=${()=>this.close("quiet")}>Open Pipeline</a>`}
          <button type="button" class="btn primary" data-testid="apply-done" data-tutorial="apply-done" @click=${()=>this.done()}>Done</button>
        </div>
      </div>`:o}renderActionError(){const e=this.actionError;return e?r`<hud-error variant="banner" no-dismiss data-testid="apply-action-error" heading="That didn't work" message=${e.message} @hud-retry=${()=>{this.actionError=null,e.retry()}}></hud-error>`:o}render(){const e=this.snap,t=e?.job??this.pending?.job??"",s=t?`Auto-apply: ${t}`:"Auto-apply";return r`<hud-drawer
      data-testid="apply-card"
      label=${s}
      .open=${this.open}
      ?modeless=${$.active.get()}
      .anchor=${"apply"}
      @hud-drawer-close=${()=>this.close("user")}
    >
      <div class="card">
        <hud-coach-inline></hud-coach-inline>
        ${this.open?r`${this.renderStrip(e)} ${this.renderDemoForm(e)} ${this.renderBody()}`:o}
        ${this.open&&this.phase==="session"&&e&&!["review","needs_input","handoff","submitted"].includes(e.state)?this.renderActionError():o}
        ${this.open&&this.phase==="session"&&e&&ge.has(e.state)&&this.note?r`<p class="note" role="status">${this.note}</p>`:o}
      </div>
      ${this.open?this.renderFoot():o}
    </hud-drawer>`}};D.styles=[V,Ye,Ce,I`
      :host {
        display: contents;
      }
      /* no-hidden-text D3: one shrinkable track, so an unbroken URL can't widen every section. */
      .card {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--sp-3);
        min-width: 0;
      }
      p {
        margin: 0;
      }
      .hint,
      .note {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      [data-tutorial-spot] {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }
      .btn sl-icon {
        pointer-events: none;
      }
      .strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .strip .host {
        flex: 1 1 12rem;
        min-width: 0;
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .strip .host b {
        font-weight: var(--fw-strong);
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .progress {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .progress-head {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        font-weight: var(--fw-strong);
      }
      .elapsed {
        margin-left: auto;
        color: var(--muted);
        font-size: var(--fs-sm);
        font-variant-numeric: tabular-nums;
      }
      ol.steps {
        display: grid;
        gap: var(--sp-1);
        margin: 0;
        padding: 0;
        list-style: none;
        font-size: var(--fs-sm);
      }
      ol.steps li {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        color: var(--muted);
      }
      ol.steps li.current {
        color: var(--text);
      }
      ol.steps li .ico {
        display: inline-grid;
        place-items: center;
        flex: none;
        width: 1em;
        height: 1em;
      }
      ol.steps li.done .ico {
        color: var(--ok);
      }
      .sending {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
      }
      .summary {
        font-weight: var(--fw-strong);
        border-radius: var(--radius);
      }
      .summary:focus {
        outline: none;
      }
      .summary:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .alert {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: 1px solid rgb(var(--warn-rgb) / 0.6);
        border-radius: var(--radius);
        background: rgb(var(--warn-rgb) / 0.08);
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .alert.bad {
        border-color: rgb(var(--bad-rgb) / 0.6);
        background: rgb(var(--bad-rgb) / 0.08);
      }
      .alert ul {
        margin: 0;
        padding-left: var(--sp-4);
      }
      section.panel h3 {
        margin: 0 0 var(--sp-2);
        font-size: var(--fs-md);
      }
      ul.rows {
        display: grid;
        gap: var(--sp-2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      li.row {
        display: grid;
        grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) auto;
        align-items: start;
        gap: var(--sp-1) var(--sp-2);
        padding-block: var(--sp-2);
        border-top: var(--border);
      }
      li.row:first-child {
        border-top: 0;
        padding-top: 0;
      }
      li.row[data-blocking='true'] {
        padding-left: var(--sp-2);
        border-left: 3px solid var(--accent);
      }
      .label {
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .req {
        margin-left: var(--sp-1);
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .value {
        min-width: 0;
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .value .one {
        display: block;
        white-space: normal;
      }
      .value .empty {
        color: var(--muted);
      }
      .row .more,
      .row .row-note,
      .row .field-error,
      .row .editor,
      .row .row-actions,
      .row .needs,
      .row .marks {
        grid-column: 1 / -1;
      }
      /* no-hidden-text D3: a site's error (often a URL) and a long value break inside the row. */
      .row .more,
      .row .row-note,
      .row .field-error {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      /* apply-agent A8: marks beside the source chip; info (the setting) is blue. */
      .marks {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
      }
      .mark {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        font-size: var(--fs-sm);
        color: var(--muted);
      }
      .mark.info,
      .claude-line .info {
        color: var(--info);
        font-weight: var(--fw-strong);
      }
      .claude-line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-3);
        margin: 0;
        font-size: var(--fs-sm);
        color: var(--muted);
      }
      .claude-line span {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
      }
      .claude-line .warn {
        color: var(--warn);
      }
      .needs {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
      }
      .row-actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
      }
      .editor {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-2);
        border: var(--border);
        border-radius: var(--radius);
      }
      .confirm-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: var(--sp-2);
      }
      .confirm-row .q {
        flex-basis: 100%;
        min-width: 0;
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
        overflow-wrap: anywhere;
      }
      /* no-hidden-text D2: a long company wraps on Submit at every width; nowrap pushed it off the left edge. */
      .confirm-row .btn {
        min-width: 0;
        max-width: 100%;
        padding-block: var(--sp-1);
        white-space: normal;
        overflow-wrap: anywhere;
        text-align: center;
      }
      .foot {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        flex: 1 1 100%;
        min-width: 0;
        gap: var(--sp-2);
      }
      .foot .hint {
        text-align: right;
      }
      .foot .end {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: var(--sp-2);
      }
      .success {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: 1px solid rgb(var(--ok-rgb) / 0.6);
        border-radius: var(--radius);
      }
      .success h3 {
        margin: 0;
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        font-size: var(--fs-lg);
      }
      .shot {
        display: grid;
        gap: var(--sp-1);
        justify-items: start;
      }
      .shot img {
        max-width: 100%;
        max-height: 320px;
        object-fit: contain;
        border: var(--border);
        border-radius: var(--radius);
      }
      .demo-form {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: 1px dashed var(--accent);
        border-radius: var(--radius);
        font-size: var(--fs-sm);
      }
      .demo-form dl {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: var(--sp-1) var(--sp-2);
        margin: 0;
      }
      .demo-form dt {
        color: var(--muted);
      }
      .demo-form dd {
        margin: 0;
        overflow-wrap: anywhere;
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
      @media (max-width: 599px) {
        li.row {
          grid-template-columns: minmax(0, 1fr);
        }
        .confirm-row {
          justify-content: stretch;
        }
        .confirm-row .btn {
          flex: 1 1 auto;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .spin {
          animation: none;
        }
      }
    `];q([R({type:Boolean,reflect:!0})],D.prototype,"open",2);q([d()],D.prototype,"phase",2);q([d()],D.prototype,"pending",2);q([d()],D.prototype,"startError",2);q([d()],D.prototype,"editing",2);q([d()],D.prototype,"rowErrors",2);q([d()],D.prototype,"busy",2);q([d()],D.prototype,"note",2);q([d()],D.prototype,"actionError",2);q([d()],D.prototype,"approving",2);q([d()],D.prototype,"braveClosed",2);q([d()],D.prototype,"now",2);D=q([W("hud-apply-card")],D);var aa=Object.defineProperty,ra=Object.getOwnPropertyDescriptor,N=(e,t,s,i)=>{for(var a=i>1?void 0:i?ra(t,s):t,n=e.length-1,l;n>=0;n--)(l=e[n])&&(a=(i?l(t,s,a):l(a))||a);return i&&a&&aa(t,s,a),a};const na={greenhouse:"Greenhouse",lever:"Lever",ashby:"Ashby",workable:"Workable"},jt=160,oa=/^\/api\/apply\/attempts\/ap-[0-9]{13}-[0-9a-f]{6}\/screenshot$/,la=/^\/download\/[a-z0-9-]+$/,da=/^\/pdf\/doc\/[a-z0-9-]+$/;let P=class extends te{constructor(){super(...arguments),this.open=!1,this.app=null,this.doc=null,this.loading=!1,this.error="",this.attempts=null,this.historyError="",this.copied="",this.copiedTimer=null,this.ctrl=null}disconnectedCallback(){super.disconnectedCallback(),this.ctrl?.abort(),this.copiedTimer&&clearTimeout(this.copiedTimer)}show(e){this.app=e,this.open=!0,this.doc=null,this.attempts=null,this.load()}dismiss(){this.ctrl?.abort(),this.open=!1,this.app=null,this.doc=null}close(){this.open=!1,this.dispatchEvent(new CustomEvent("hud-apply-details-close",{bubbles:!0,composed:!0}))}async load(){const e=this.app;if(!e)return;this.ctrl?.abort();const t=new AbortController;this.ctrl=t,this.loading=!0,this.error="";try{const s=await b.apply.details(e.id,{signal:t.signal});if(this.app!==e)return;this.doc=s,f(`Application details for ${s.job}: ${s.rows.filter(i=>i.copyable).length} ready to copy.`)}catch(s){if(T(s)||this.app!==e)return;this.error=s instanceof Error?s.message:String(s)}finally{this.ctrl===t&&(this.loading=!1)}await this.loadHistory(e,t.signal)}async loadHistory(e=this.app,t){if(e){this.historyError="",this.attempts=null;try{const{attempts:s}=await b.apply.attempts(e.id,t?{signal:t}:{});this.app===e&&(this.attempts=s)}catch(s){if(T(s)||this.app!==e)return;this.historyError=s instanceof Error?s.message:String(s)}}}async copy(e,t){try{await navigator.clipboard.writeText(t),this.copied=e,this.copiedTimer&&clearTimeout(this.copiedTimer),this.copiedTimer=setTimeout(()=>this.copied="",2e3),f(`Copied ${e}`)}catch{S.show({message:"Couldn't copy. Select the text and copy it yourself.",variant:"error",key:"apply-copy"})}}allText(e){return e.rows.filter(t=>t.copyable&&t.value).map(t=>`${t.label}: ${t.value}`).join(`
`)}renderRow(e){const t=e.value.length>jt,s=this.copied===e.label;return r`<li class="row" data-testid="apply-detail" data-key=${e.key}>
      <span class="label">${e.label}</span>
      <span class="value">
        ${e.copyable?t?r`<span class="one">${e.value.slice(0,jt)}…</span>`:r`<span class="one">${e.value}</span>`:r`<span class="note">${e.note??"Not available to copy."}</span>`}
      </span>
      ${e.copyable?r`<button type="button" class="btn sm ghost" data-testid="apply-copy" aria-label="${s?"Copied":"Copy"} ${e.label}" title="Copy ${e.label}" @click=${()=>{this.copy(e.label,e.value)}}>
            <sl-icon name=${s?"check2":"clipboard"} aria-hidden="true"></sl-icon>${s?"Copied":"Copy"}
          </button>`:r`<span></span>`}
      ${t&&e.copyable?r`<details class="disclosure more"><summary>Show all</summary><p>${e.value}</p></details>`:o}
    </li>`}renderHistory(){if(this.historyError)return r`<hud-error data-testid="apply-history-error" heading="Couldn't load the auto-apply history" message=${this.historyError} @hud-retry=${()=>{this.loadHistory()}}></hud-error>`;const e=this.attempts;return e?e.length?r`<ul class="history" data-testid="apply-history">
      ${e.map(t=>{const s=na[t.ats]??t.ats,i=t.state==="submitted"?"ok":t.state==="failed"?"bad":"neutral";return r`<li data-testid="apply-attempt" data-attempt-id=${t.attempt_id}>
          <span class="head">
            <hud-chip tone=${i}>${Zi(t.state,t.submitted_by,t.error_code)}</hud-chip>
            <span>${ee(t.submitted_ms??t.started_ms)} · ${s} · ${t.field_summary.total} fields</span>
          </span>
          ${t.screenshot_url&&oa.test(t.screenshot_url)?r`<img src=${t.screenshot_url} alt="Confirmation page from ${s}" loading="lazy" />
                <a href=${t.screenshot_url} target="_blank" rel="noopener">Open full size<span class="sr"> (opens in a new tab)</span></a>`:o}
        </li>`})}
    </ul>`:r`<p class="note" data-testid="apply-history-empty">No auto-apply for this mission yet.</p>`:r`<p class="note" role="status"><span class="spin" aria-hidden="true"></span> Loading the auto-apply history…</p>`}renderBody(){if(this.error)return r`<hud-error data-testid="apply-details-error" heading="Couldn't load the details" message=${this.error} @hud-retry=${()=>{this.load()}}></hud-error>`;const e=this.doc;if(!e||this.loading)return r`<hud-state kind="loading" heading="Loading the application details…"></hud-state>`;const t=e.cover_letter;return r`<div class="wrap">
      <p class="hint">
        Copy what a form asks for.<hud-info-tip
          in-modal
          label="About these details"
          text="Copy what a form asks for. Only true, approved values are listed; nothing is sent from here."
        ></hud-info-tip>
      </p>
      <section class="panel" aria-labelledby="apply-d-you">
        <h3 id="apply-d-you">Your details</h3>
        <ul class="rows">
          ${e.rows.filter(s=>s.key!=="answer"&&s.key!=="cover_letter_text").map(s=>this.renderRow(s))}
        </ul>
        ${e.rows.some(s=>s.key!=="answer"&&s.key!=="cover_letter_text")?o:r`<hud-state compact kind="empty" heading="No details to copy yet" message="Add your contact details in Settings → Profile."></hud-state>`}
      </section>
      <section class="panel" aria-labelledby="apply-d-docs">
        <h3 id="apply-d-docs">Documents</h3>
        <div class="actions">
          <span class="note">Resume: ${e.resume.file}</span>
          ${$.active.get()||!la.test(e.resume.download_url)?o:r`<a class="btn sm" data-testid="apply-details-resume" href=${e.resume.download_url} download=${e.resume.file}><sl-icon name="download" aria-hidden="true"></sl-icon>Download resume</a>`}
        </div>
        ${t.status==="approved"&&t.text?r`<div class="actions">
                <span class="note">Approved cover letter</span>
                <button type="button" class="btn sm ghost" data-testid="apply-copy" aria-label="Copy Cover letter" @click=${()=>{this.copy("Cover letter",t.text??"")}}>
                  <sl-icon name=${this.copied==="Cover letter"?"check2":"clipboard"} aria-hidden="true"></sl-icon>${this.copied==="Cover letter"?"Copied":"Copy"}
                </button>
                ${t.pdf_url&&da.test(t.pdf_url)&&!$.active.get()?r`<a class="btn sm" href=${t.pdf_url} target="_blank" rel="noopener">Cover letter PDF<span class="sr"> (opens in a new tab)</span></a>`:o}
              </div>
              <pre class="letter" tabindex="0" aria-label="Approved cover letter">${t.text}</pre>`:t.status==="draft"||e.rows.some(s=>s.key==="cover_letter_text"&&!s.copyable)?r`<p class="note"><b>Cover letter:</b> ${e.rows.find(s=>s.key==="cover_letter_text"&&!s.copyable)?.note??"Draft: approve it in Generate first."}</p>`:r`<p class="note">No cover letter for this mission. Generate one in Resumes → Generate.</p>`}
      </section>
      ${e.rows.some(s=>s.key==="answer")?r`<section class="panel" aria-labelledby="apply-d-answers">
            <h3 id="apply-d-answers">Approved answers</h3>
            <ul class="rows">
              ${e.rows.filter(s=>s.key==="answer").map(s=>this.renderRow(s))}
            </ul>
          </section>`:o}
      <section class="panel" aria-labelledby="apply-d-history">
        <h3 id="apply-d-history">Auto-apply history</h3>
        ${this.renderHistory()}
      </section>
    </div>`}render(){const e=this.doc,t=`Application details: ${this.app?.job??""}`;return r`<hud-drawer data-testid="apply-details-panel" label=${t} .open=${this.open} ?modeless=${$.active.get()} .anchor=${"apply-details"} @hud-drawer-close=${()=>this.close()}>
      ${this.open?this.renderBody():o}
      ${this.open&&e&&!this.error?r`<div slot="footer" class="foot">
            ${e.listing_url&&/^https?:\/\//i.test(e.listing_url)?r`<a class="btn ghost info" href=${e.listing_url} target="_blank" rel="noopener noreferrer">Open listing<span class="sr"> (opens in a new tab)</span></a>`:o}
            <button type="button" class="btn primary" data-testid="apply-copy-all" ?disabled=${!e.rows.some(s=>s.copyable&&s.value)} @click=${()=>{this.copy("all details",this.allText(e))}}>
              <sl-icon name="clipboard-check" aria-hidden="true"></sl-icon>Copy all
            </button>
          </div>`:o}
    </hud-drawer>`}};P.styles=[V,Ye,I`
      :host {
        display: contents;
      }
      .wrap {
        display: grid;
        gap: var(--sp-3);
      }
      p {
        margin: 0;
      }
      .note,
      .hint {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      ul.rows {
        display: grid;
        gap: var(--sp-2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      li.row {
        display: grid;
        grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) auto;
        align-items: start;
        gap: var(--sp-1) var(--sp-2);
        padding-block: var(--sp-2);
        border-top: var(--border);
      }
      li.row:first-child {
        border-top: 0;
        padding-top: 0;
      }
      .label {
        font-size: var(--fs-sm);
        color: var(--muted);
        overflow-wrap: anywhere;
      }
      .value {
        min-width: 0;
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      /* no-hidden-text D2: the value wraps in full (a title never shows on touch or keyboard). */
      .value .one {
        display: block;
        white-space: normal;
      }
      .row .more,
      .row .row-note {
        grid-column: 1 / -1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .letter {
        margin: 0;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font: var(--fs-sm) / var(--lh) var(--font);
        max-height: 16rem;
        overflow: auto;
      }
      .actions,
      .foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .foot {
        flex: 1 1 100%;
        justify-content: flex-end;
      }
      section.panel h3 {
        margin: 0 0 var(--sp-2);
        font-size: var(--fs-md);
      }
      ul.history {
        display: grid;
        gap: var(--sp-3);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      ul.history li {
        display: grid;
        gap: var(--sp-1);
      }
      ul.history .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        font-size: var(--fs-sm);
      }
      ul.history img {
        max-width: 100%;
        max-height: 160px;
        object-fit: contain;
        justify-self: start;
        border: var(--border);
        border-radius: var(--radius);
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
      @media (max-width: 599px) {
        li.row {
          grid-template-columns: minmax(0, 1fr);
        }
      }
    `];N([R({type:Boolean,reflect:!0})],P.prototype,"open",2);N([d()],P.prototype,"app",2);N([d()],P.prototype,"doc",2);N([d()],P.prototype,"loading",2);N([d()],P.prototype,"error",2);N([d()],P.prototype,"attempts",2);N([d()],P.prototype,"historyError",2);N([d()],P.prototype,"copied",2);P=N([W("hud-apply-details")],P);const ca=50,Dt={q:"",kind:"",status:"",sort:"updated_desc",group:!1},pa=[{value:"",label:"All types"},{value:"cover_letter",label:"Cover letter"},{value:"answers",label:"Application answers"},{value:"interview_prep",label:"Interview prep"},{value:"recommendation_letter",label:"Recommendation letter"},{value:"outreach_email",label:"Email"}],Tt=[{value:"",label:"All"},{value:"draft",label:"Draft"},{value:"in_review",label:"In review"},{value:"approved",label:"Approved"},{value:"sent",label:"Sent"},{value:"failed",label:"Not sent"}],Rt=[{value:"updated_desc",label:"Newest"},{value:"updated_asc",label:"Oldest"},{value:"title",label:"Title A–Z"},{value:"job",label:"Job"}];function qt(e,t=0,s=ca){const i={},a=e.q.trim();return a&&(i.q=a),e.kind&&(i.kind=[e.kind]),e.status&&(i.status=[e.status]),i.sort=e.group?"job":e.sort,i.limit=s,i.offset=t,i}function ha(e){return!!e.q.trim()||!!e.kind||!!e.status}const ua={draft:"warning",in_review:"primary",approved:"success",sent:"neutral",failed:"danger"};function as(e){return ua[e]??"neutral"}function fa(e){const t=new Map;let s=null;for(const i of e){if(!i.job){s??={job:null,label:"No job",items:[]},s.items.push(i);continue}const a=i.job.toLowerCase();let n=t.get(a);n||t.set(a,n={job:i.job,label:i.job,items:[]}),n.items.push(i)}return s?[...t.values(),s]:[...t.values()]}function ma(e,t){return t?e<t?`${e} of ${t} shown`:`${t} ${t===1?"document":"documents"}`:"No documents"}function rs(e,t=Date.now()){return{text:Be(e,t),title:new Date(e).toLocaleString()}}function ba(e){return`${e.normalize("NFKD").replace(/[̀-ͯ]/g,"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,80).replace(/-+$/g,"")||"document"}.txt`}function ns(e){return e==="recommendation_letter"?"Letters":e==="outreach_email"?"Outreach":"Generator"}function ga(e){return e.needs_approval?e.status==="in_review"?`In review: not approved yet. Approve it in ${ns(e.kind)} before you use it.`:"Draft: not approved yet. Approve it in its source before you use it.":e.kind==="outreach_email"&&e.status==="draft"?"Draft: not sent yet. Send it from Outreach.":null}function os(e){const t=[e.job,e.company].filter(s=>!!s);return t.length?t.join(" · "):"No job"}var va=Object.defineProperty,ya=Object.getOwnPropertyDescriptor,ie=(e,t,s,i)=>{for(var a=i>1?void 0:i?ya(t,s):t,n=e.length-1,l;n>=0;n--)(l=e[n])&&(a=(i?l(t,s,a):l(a))||a);return i&&a&&va(t,s,a),a};const Ft=e=>e&&/^#\/[\w\-/%.]+$/.test(e)?e:null,wa=e=>e&&/^\/(?!\/)[\w\-/%.]+$/.test(e)?e:null;let B=class extends te{constructor(){super(...arguments),this.item=null,this.doc=null,this.phase="idle",this.error="",this.inModal=!1,this.pdfAction=async e=>{const t=this.doc;if(!t)return null;const s=await b.documents.pdf(t.id,{signal:e});return Me(s.blob,s.filename),s.filename}}async copy(){await this.updateComplete;const e=this.renderRoot.querySelector('[data-testid="doc-copy"]');return e?e.copy():!1}async focusTitle(){await this.updateComplete;const e=this.renderRoot.querySelector("h2");e?.scrollIntoView?.({block:"nearest"}),e?.focus({preventScroll:!0})}saveTxt(e){const t=ba(e.title);Me(new Blob([e.text],{type:"text/plain;charset=utf-8"}),t),f(`Saved ${t}`)}async copyRich(e){const t=await gs(e.text),s=t?`Copied as rich text: ${e.title}`:"Couldn't copy as rich text. Use Copy instead.";S.show({message:s,variant:t?"ok":"error",key:"copy"}),f(s)}renderHead(e){const t=rs(e.updated_ms),s=[os(e),e.counterpart].filter(Boolean).join(" · ");return r`<header class="head">
      <div class="tags">
        <hud-chip>${e.kind_label}</hud-chip>
        <sl-badge variant=${as(e.status)} pill>${e.status_label}</sl-badge>
      </div>
      <h2 tabindex="-1" id="doc-title">${e.title}</h2>
      <p class="meta">${s} · Updated <time datetime=${e.updated_at} title=${t.title}>${t.text}</time></p>
    </header>`}renderBody(e){const t={...e,source_link:Ft(e.source_link),approve_link:Ft(e.approve_link),pdf_url:wa(e.pdf_url)},s=ga(t),i=ns(t.kind),a=Ht(t);return r`
      <div class="actions" role="group" aria-label="Document actions">
        <hud-copy-button
          data-testid="doc-copy"
          data-tutorial="documents-copy"
          keyshortcuts="c"
          variant="primary"
          tooltip="Copy the text (C)"
          @hud-copied=${n=>{n.detail.ok&&v("documents:copied")}}
          select-target="#doc-text"
          item-title=${t.title}
          .text=${t.text}
          draft=${a}
          ?in-modal=${this.inModal}
        ></hud-copy-button>
        ${vs()?r`<button type="button" class="btn" data-testid="doc-copy-rich" aria-label="Copy ${t.title} as rich text" title="Paragraphs and bullet lists, for an email or a document" @click=${()=>{this.copyRich(t)}}>
              <sl-icon name="file-richtext" aria-hidden="true"></sl-icon>Copy as rich text
            </button>`:o}
        ${t.source_link?r`<a class="btn" data-testid="doc-open-source" href=${t.source_link}><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open in ${i}</a>`:o}
        ${t.approve_link?r`<a class="btn" data-testid="doc-approve" data-tutorial="documents-approve" href=${t.approve_link} aria-describedby="doc-approve-help"><sl-icon name="patch-check" aria-hidden="true"></sl-icon>Review and approve</a>`:o}
        ${t.has_pdf&&t.pdf_url?t.kind==="recommendation_letter"?r`<a class="btn" data-testid="doc-pdf" href=${t.pdf_url} target="_blank" rel="noopener"><sl-icon name="file-earmark-pdf" aria-hidden="true"></sl-icon>Open PDF</a>`:r`<hud-busy-button data-testid="doc-pdf" icon="file-earmark-pdf" label="Download PDF" busy-label="Rendering the PDF…" cancellable .action=${this.pdfAction}></hud-busy-button>`:o}
        <button type="button" class="btn" data-testid="doc-save-txt" aria-label="Save ${t.title} as a .txt file" @click=${()=>this.saveTxt(t)}>
          <sl-icon name="file-earmark-text" aria-hidden="true"></sl-icon>Save as .txt
        </button>
      </div>
      ${t.approve_link?r`<p class="help" id="doc-approve-help">Approval happens in ${i}, where you confirm you read this exact text.</p>`:o}
      ${t.source_link||t.mission_id?o:r`<p class="help" data-testid="doc-outside">Made outside a mission: it can only be read and copied here.</p>`}
      ${s?r`<p class="banner ${t.needs_approval?"":"info"}" data-testid="doc-banner" id="doc-banner">${s}</p>`:o}
      ${t.kind==="outreach_email"?r`<p class="subject"><span class="k">Subject</span><span>${t.subject||"(no subject)"}</span>
            <hud-copy-button data-testid="doc-copy-subject" size="sm" label="Copy subject" tooltip="Copy the subject line" item-title=${t.title} .text=${t.subject??""} draft=${a} ?in-modal=${this.inModal}></hud-copy-button>
          </p>`:o}
      ${t.needs_approval?r`<span class="draft-tag" aria-hidden="true">DRAFT</span>`:o}
      <pre class="doc-text ${t.needs_approval?"draft":""}" data-testid="doc-text" id="doc-text" role="region" tabindex="0" aria-label="${t.kind_label} text">${t.text}</pre>
      ${t.items.some(n=>!n.answered)?r`<ul class="answers" aria-label="Unanswered questions">${t.items.filter(n=>!n.answered).map(n=>r`<li>${n.question}${n.note?r` (${n.note})`:o}</li>`)}</ul>`:o}
    `}render(){const e=this.doc??this.item;return this.phase==="loading"&&!e?r`<hud-state kind="loading" compact heading="Loading the text…"></hud-state>`:this.phase==="idle"||!e?r`<hud-state compact message="Choose a document to read it here. Copy, open it in its source, or save it as .txt."></hud-state>`:this.phase==="gone"?r`${this.renderHead(e)}<hud-state kind="error" no-retry heading="This document no longer exists" message="It was deleted in its source.">
          <button slot="action" type="button" class="btn" data-testid="doc-refresh" @click=${()=>this.dispatchEvent(new CustomEvent("hud-pane-refresh",{bubbles:!0,composed:!0}))}>
            <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Refresh the list
          </button>
        </hud-state>`:this.phase==="error"?r`${this.renderHead(e)}<hud-state kind="error" heading="Couldn't load this document" message=${this.error} @hud-retry=${t=>{t.stopPropagation(),this.dispatchEvent(new CustomEvent("hud-pane-retry",{bubbles:!0,composed:!0}))}}></hud-state>`:r`${this.renderHead(e)}${this.phase==="loading"||!this.doc?r`<hud-state kind="loading" compact heading="Loading the text…"></hud-state>`:this.renderBody(this.doc)}`}};B.styles=[V,I`
      :host {
        display: block;
        min-width: 0;
      }
      .head {
        display: grid;
        gap: var(--sp-2);
        margin-bottom: var(--sp-3);
      }
      .tags {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      h2 {
        margin: 0;
        font-size: var(--fs-lg);
        font-weight: var(--fw-strong);
        line-height: var(--lh-tight);
        overflow-wrap: anywhere;
      }
      h2:focus {
        outline: none;
      }
      h2:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .meta {
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .subject {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin: 0 0 var(--sp-3);
        overflow-wrap: anywhere;
      }
      .subject .k {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .banner {
        margin: 0 0 var(--sp-3);
        padding: var(--sp-2) var(--sp-3);
        border: 1px solid rgb(var(--warn-rgb) / 0.5);
        border-radius: var(--radius);
        background: rgb(var(--warn-rgb) / 0.08);
        color: var(--text);
        font-size: var(--fs-sm);
      }
      .banner.info {
        border-color: var(--line);
        background: transparent;
        color: var(--muted);
      }
      .doc-text {
        position: relative;
        margin: 0;
        padding: var(--sp-4);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        color: var(--text);
        font: var(--fs-md) / var(--lh) var(--font);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        overflow: hidden;
      }
      .doc-text.draft {
        border-style: dashed;
        border-color: rgb(var(--warn-rgb) / 0.6);
      }
      /* A visible DRAFT tag above a draft's text (the watermark alone is faint on a long text). */
      .draft-tag {
        display: inline-block;
        margin-bottom: var(--sp-1);
        padding: 0 var(--sp-2);
        border: 1px solid var(--warn);
        border-radius: var(--radius);
        color: var(--warn);
        font-size: var(--fs-xs);
        font-weight: var(--fw-strong);
        letter-spacing: var(--track-caps);
      }
      .doc-text:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      /* The DRAFT watermark: decoration only. The alt text "" keeps screen readers off it (the
         banner says it), and it is never part of the copied text (copied from data, D6). */
      .doc-text.draft::before {
        content: 'DRAFT' / '';
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        color: var(--muted);
        opacity: 0.2;
        font-size: var(--fs-3xl);
        font-weight: var(--fw-strong);
        letter-spacing: var(--track-caps);
        transform: rotate(-24deg);
        pointer-events: none;
        user-select: none;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-3);
      }
      .help {
        margin: calc(-1 * var(--sp-1)) 0 var(--sp-3);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* no-hidden-text D3: a URL in an unanswered question breaks inside the pane. */
      .answers {
        margin: var(--sp-3) 0 0;
        padding-left: var(--sp-4);
        color: var(--muted);
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
    `];ie([R({attribute:!1})],B.prototype,"item",2);ie([R({attribute:!1})],B.prototype,"doc",2);ie([R()],B.prototype,"phase",2);ie([R()],B.prototype,"error",2);ie([R({type:Boolean,attribute:"in-modal"})],B.prototype,"inModal",2);B=ie([W("hud-document-pane")],B);var $a=Object.defineProperty,xa=Object.getOwnPropertyDescriptor,j=(e,t,s,i)=>{for(var a=i>1?void 0:i?xa(t,s):t,n=e.length-1,l;n>=0;n--)(l=e[n])&&(a=(i?l(t,s,a):l(a))||a);return i&&a&&$a(t,s,a),a};const ka=250,ve="all",H=(e,t)=>`${e}/${t}`;let E=class extends te{constructor(){super(...arguments),this.active=!1,this.toolbar={...Dt},this.items=[],this.total=0,this.nextOffset=null,this.phase="idle",this.listBusy=!1,this.error="",this.openKey=null,this.openItem=null,this.doc=null,this.panePhase="idle",this.paneError="",this.narrow=!1,this.drawerOpen=!1,this.loaded=!1,this.listCtrl=null,this.detailCtrl=null,this.searchTimer=null,this.kept=null,this.offs=[],this.narrowQuery=null,this.onNarrow=()=>{const e=this.narrow;this.narrow=!!this.narrowQuery?.matches,e&&!this.narrow?this.drawerOpen=!1:!e&&this.narrow&&this.openKey&&(this.drawerOpen=!0)},this.moreAction=async e=>{if(this.listBusy||this.searchTimer)return 0;const t=this.items.length,s=this.listCtrl,i=this.items,a=await b.library.list(qt(this.toolbar,t),{signal:e});if(s!==this.listCtrl||i!==this.items)return 0;const n=a.items[0];return this.items=[...this.items,...a.items],this.total=a.total,this.nextOffset=a.next_offset,await this.updateComplete,a.next_offset===null&&n&&this.rowButton(H(n.kind,n.id))?.focus(),a.items.length}}connectedCallback(){super.connectedCallback(),this.narrowQuery=typeof window.matchMedia=="function"?window.matchMedia(Bt("md")):null,this.narrowQuery?.addEventListener?.("change",this.onNarrow),this.narrow=!!this.narrowQuery?.matches,this.offs.push($e("c",e=>this.onCopyKey(e)),ys(e=>this.sandboxChanged(e)))}disconnectedCallback(){super.disconnectedCallback(),this.narrowQuery?.removeEventListener?.("change",this.onNarrow);for(const e of this.offs)e();this.offs=[],this.searchTimer&&clearTimeout(this.searchTimer),this.listCtrl?.abort(),this.detailCtrl?.abort()}updated(e){e.has("active")&&this.active&&this.load()}async load(){this.listCtrl?.abort();const e=new AbortController;this.listCtrl=e,(!this.loaded||this.phase==="error")&&(this.phase="loading"),this.listBusy=!0;try{const t=await b.library.list(qt(this.toolbar),{signal:e.signal});if(e!==this.listCtrl)return;this.items=t.items,this.total=t.total,this.nextOffset=t.next_offset,this.phase="ready",this.error="",this.loaded=!0}catch(t){if(T(t)||e!==this.listCtrl)return;this.error=t instanceof Error?t.message:String(t),this.phase="error"}finally{e===this.listCtrl&&(this.listBusy=!1)}}async textOf(e){return this.doc&&this.doc.kind===e.kind&&this.doc.id===e.id?this.doc.text:(await b.library.get(e.kind,e.id,{signal:AbortSignal.timeout?.(15e3)})).text}async open(e,t,s={}){this.detailCtrl?.abort();const i=new AbortController;this.detailCtrl=i;const a=H(e,t);this.openKey=a,this.openItem=this.items.find(l=>H(l.kind,l.id)===a)??null,this.doc=null,this.paneError="",this.panePhase="loading",this.narrow&&(this.drawerOpen=!0),this.active&&X(rt(e,t));const n=!!(s.focus&&this.openItem);n&&this.focusPaneTitle();try{const l=await b.library.get(e,t,{signal:i.signal});if(i!==this.detailCtrl)return;this.doc=l,this.openItem=l,this.panePhase="ready",f(`${l.title} opened, ${l.status_label}`),await this.updateComplete,s.focus&&!n&&this.focusPaneTitle(),v("documents:opened")}catch(l){if(T(l)||i!==this.detailCtrl)return;this.panePhase=l instanceof A&&l.status===404?"gone":"error",this.paneError=l instanceof Error?l.message:String(l)}}closeItem(){this.detailCtrl?.abort(),this.openKey=null,this.openItem=null,this.doc=null,this.panePhase="idle",this.drawerOpen=!1,this.active&&X(rt())}async focusPaneTitle(){await this.updateComplete,await this.pane()?.focusTitle()}pane(){return this.renderRoot.querySelector("hud-document-pane")}rowButton(e){return this.renderRoot.querySelector(`li.row[data-key="${CSS.escape(e)}"] .row-open`)}onDrawerClose(){const e=this.openKey;this.closeItem(),this.updateComplete.then(()=>(e?this.rowButton(e):null)?.focus())}setToolbar(e,t=!1){this.toolbar={...this.toolbar,...e},this.searchTimer&&clearTimeout(this.searchTimer),this.searchTimer=null,this.load().then(()=>{t&&this.updateComplete.then(()=>v("documents:filtered"))})}onSearchInput(e){this.toolbar={...this.toolbar,q:e},this.searchTimer&&clearTimeout(this.searchTimer),this.searchTimer=setTimeout(()=>{this.searchTimer=null,this.load().then(()=>{this.toolbar.q.trim()&&this.updateComplete.then(()=>v("documents:searched"))})},ka)}onSearchKey(e){e.key!=="Escape"||!this.toolbar.q||(e.preventDefault(),e.stopPropagation(),e.target.value="",this.setToolbar({q:""}))}clearFilters(){this.setToolbar({q:"",kind:"",status:""});const e=this.renderRoot.querySelector("#doc-search");e&&(e.value=""),this.updateComplete.then(()=>this.renderRoot.querySelector("#doc-search")?.focus())}onCopyKey(e){const t=this.getRootNode().host;!this.active||t?.hidden||!this.openKey||this.panePhase!=="ready"||this.narrow&&!this.drawerOpen||(e.preventDefault(),this.pane()?.copy())}sandboxChanged(e){e&&!this.kept&&(this.kept={...this.toolbar});const t=e?null:this.kept;e||(this.kept=null),this.detailCtrl?.abort(),this.openKey=null,this.openItem=null,this.doc=null,this.panePhase="idle",this.drawerOpen=!1,this.toolbar=t?{...t}:{...Dt};const s=this.renderRoot.querySelector("#doc-search");s&&(s.value=this.toolbar.q),this.items=[],this.loaded=!1,this.phase=this.active||t?"loading":"idle",(this.active||t)&&this.load()}renderToolbar(){const e=this.toolbar,t=this.items.length;return r`<div class="toolbar" role="search" aria-label="Find documents">
      <div class="field search">
        <label class="field-label" for="doc-search">Search</label>
        <input
          id="doc-search"
          class="field-input"
          type="search"
          data-testid="doc-search"
          data-tutorial="documents-search"
          placeholder="Title, job, company or text"
          autocomplete="off"
          .value=${e.q}
          @input=${s=>this.onSearchInput(s.target.value)}
          @keydown=${s=>this.onSearchKey(s)}
        />
      </div>
      <sl-select
        size="small"
        hoist
        label="Type"
        data-testid="doc-type"
        data-tutorial="documents-type"
        .value=${e.kind||ve}
        @sl-change=${s=>{const i=s.target.value;this.setToolbar({kind:nt(i)?i:""},!0)}}
      >
        ${pa.map(s=>r`<sl-option value=${s.value||ve}>${s.label}</sl-option>`)}
      </sl-select>
      <sl-select
        size="small"
        hoist
        label="Status"
        data-testid="doc-status"
        .value=${e.status||ve}
        @sl-change=${s=>{const i=s.target.value;this.setToolbar({status:Tt.some(a=>a.value&&a.value===i)?i:""},!0)}}
      >
        ${Tt.map(s=>r`<sl-option value=${s.value||ve}>${s.label}</sl-option>`)}
      </sl-select>
      <sl-select
        size="small"
        hoist
        label="Sort"
        data-testid="doc-sort"
        .value=${e.group?"job":e.sort}
        ?disabled=${e.group}
        help-text=${e.group?"By job while grouped":""}
        @sl-change=${s=>{const i=s.target.value;Rt.some(a=>a.value===i)&&i!==e.sort&&!e.group&&this.setToolbar({sort:i})}}
      >
        ${Rt.map(s=>r`<sl-option value=${s.value}>${s.label}</sl-option>`)}
      </sl-select>
      <button
        type="button"
        class="btn sm group"
        data-testid="doc-group"
        aria-pressed=${e.group?"true":"false"}
        @click=${()=>this.setToolbar({group:!e.group})}
      ><sl-icon name="collection" aria-hidden="true"></sl-icon>Group by job</button>
      <p class="result" role="status" data-testid="doc-result">${this.phase==="ready"?ma(t,this.total):""}</p>
    </div>`}renderRow(e,t){const s=H(e.kind,e.id),i=rs(e.updated_ms),a=s===this.openKey;return r`<li class="row ${a?"current":""}" data-key=${s}>
      <div class="row-main">
        <button
          type="button"
          class="row-open"
          data-testid="doc-row-open"
          data-tutorial=${t?"documents-row-open":o}
          aria-current=${a?"true":o}
          @click=${()=>{this.open(e.kind,e.id,{focus:!0})}}
        >${e.title}</button>
        <div class="row-meta">
          <hud-chip>${e.kind_label}</hud-chip>
          <span class="where">${[os(e),e.counterpart].filter(Boolean).join(" · ")}</span>
        </div>
      </div>
      <div class="row-side">
        <sl-badge variant=${as(e.status)} pill>${e.status_label}</sl-badge>
        <time datetime=${e.updated_at} title=${i.title}>${i.text}</time>
        <hud-copy-button
          size="sm"
          data-testid="doc-row-copy"
          data-tutorial=${t?"documents-row-copy":o}
          item-title=${e.title}
          draft=${Ht(e)}
          .getText=${()=>this.textOf(e)}
        ></hud-copy-button>
      </div>
    </li>`}renderList(){if(this.phase==="idle")return o;if(this.phase==="loading")return r`<hud-state kind="loading" heading="Loading documents…"></hud-state>`;if(this.phase==="error")return r`<hud-state kind="error" heading="Couldn't load your documents" message=${this.error} @hud-retry=${()=>{this.load()}}></hud-state>`;if(!this.items.length)return ha(this.toolbar)?r`<hud-state compact message="No documents match these filters">
          <button slot="action" type="button" class="btn sm" data-testid="doc-clear" @click=${()=>this.clearFilters()}>Clear filters</button>
        </hud-state>`:r`<hud-state
        kind="empty"
        heading="No documents yet"
        message="Cover letters, answers, interview prep, recommendation letters and outreach emails you create show up here, ready to copy."
      >
        <button slot="action" type="button" class="btn primary" data-testid="doc-go-missions" @click=${()=>this.dispatchEvent(new CustomEvent("hud-documents-missions",{bubbles:!0,composed:!0}))}>
          <sl-icon name="arrow-left" aria-hidden="true"></sl-icon>Go to Missions
        </button>
      </hud-state>`;let e=!1;const t=a=>{const n=!e;return e=!0,this.renderRow(a,n)},s=this.toolbar.group?fa(this.items).map(a=>r`<h3 class="group-head">${a.label}<sl-badge variant="neutral" pill aria-hidden="true">${a.items.length}</sl-badge><span class="vh">, ${a.items.length===1?"1 document":`${a.items.length} documents`}</span></h3>
            <ul class="rows" aria-busy=${this.listBusy?"true":"false"}>${He(a.items,n=>H(n.kind,n.id),t)}</ul>`):r`<ul class="rows" data-testid="doc-list" aria-label="Documents" aria-busy=${this.listBusy?"true":"false"}>${He(this.items,a=>H(a.kind,a.id),t)}</ul>`,i=this.total-this.items.length;return r`${s}
      ${this.nextOffset!==null&&i>0?r`<div class="more"><hud-busy-button data-testid="doc-more" ?disabled=${this.listBusy} label="Show more (${i} left)" busy-label="Loading more…" .action=${this.moreAction}></hud-busy-button></div>`:o}`}renderPane(e){const t=!this.openKey||this.items.some(s=>H(s.kind,s.id)===this.openKey);return r`${t||this.phase!=="ready"?o:r`<p class="not-listed" data-testid="doc-not-listed" role="note">Not in the current list: your search or filters hide it.</p>`}<hud-document-pane
      data-testid="doc-pane"
      .item=${this.openItem}
      .doc=${this.doc}
      .phase=${this.panePhase}
      .error=${this.paneError}
      ?in-modal=${e}
      @hud-pane-refresh=${()=>{this.closeItem(),this.load().then(()=>this.renderRoot.querySelector(".row-open")?.focus())}}
      @hud-pane-retry=${()=>{const[s,i]=(this.openKey??"").split("/");s&&i&&nt(s)&&this.open(s,i)}}
    ></hud-document-pane>`}render(){const e=!this.narrow&&!!this.openKey,t=this.openItem?.title??"Document";return r`<div class="layout ${e?"has-pane":""}">
        <section class="panel list-col" aria-labelledby="docs-h">
          <h2 class="vh" id="docs-h">Documents</h2>
          ${this.renderToolbar()}${this.renderList()}
        </section>
        ${e?r`<section class="panel pane-col" aria-label="Reading pane">${this.renderPane(!1)}</section>`:o}
      </div>
      ${this.narrow?r`<hud-drawer data-testid="doc-drawer" label=${t} .anchor=${"doc"} ?modeless=${$.active.get()} .open=${this.drawerOpen&&!!this.openKey} @hud-drawer-close=${()=>this.onDrawerClose()}>
            ${this.openKey?this.renderPane(!0):o}
          </hud-drawer>`:o}`}};E.styles=[V,Ce,I`
      :host {
        display: block;
        min-width: 0;
      }
      .vh {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .layout {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--sp-4);
        align-items: start;
      }
      @media (min-width: 960px) {
        .layout.has-pane {
          grid-template-columns: minmax(18rem, 2fr) minmax(0, 3fr);
        }
        .pane-col {
          position: sticky;
          top: calc(var(--tut-sticky-top, 0px) + var(--sp-2));
          max-height: calc(100dvh - var(--sp-12) - var(--sp-12));
          overflow: auto;
          overscroll-behavior: contain;
        }
      }
      /* The list's own width decides the row layout (the pane beside it leaves ~300 px at 1024). */
      .list-col {
        container-type: inline-size;
      }
      .panel {
        min-width: 0;
        padding: var(--sp-4);
        border: var(--border);
        border-radius: var(--radius-panel);
        background: var(--panel);
      }
      .toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: var(--sp-2) var(--sp-3);
        margin-bottom: var(--sp-3);
      }
      .toolbar .search {
        flex: 1 1 16rem;
        min-width: 0;
        margin: 0;
      }
      .toolbar sl-select {
        flex: 1 1 12rem;
        min-width: 12rem;
      }
      .result {
        flex: 1 0 100%;
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      @media (max-width: 599px) {
        .toolbar .search {
          flex-basis: 100%;
        }
        .toolbar sl-select,
        .toolbar .group {
          flex: 1 1 calc(50% - var(--sp-3));
        }
      }
      ul.rows {
        display: grid;
        gap: var(--sp-2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      ul.rows[aria-busy='true'] {
        opacity: 0.6;
      }
      li.row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--sp-2) var(--sp-3);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      li.row.current {
        border-color: var(--accent);
      }
      .row-main {
        display: grid;
        gap: var(--sp-1);
        min-width: 0;
      }
      .row-open {
        justify-self: start;
        max-width: 100%;
        min-height: var(--target-min);
        padding: 0;
        border: 0;
        background: none;
        color: var(--text);
        font: inherit;
        font-weight: var(--fw-strong);
        text-align: left;
        overflow-wrap: anywhere;
        cursor: pointer;
      }
      .row-open:hover {
        text-decoration: underline;
      }
      .row-open:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
        border-radius: var(--radius);
      }
      .row-meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .row-side {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: var(--sp-2);
      }
      .row-side time {
        color: var(--muted);
        font-size: var(--fs-sm);
        white-space: nowrap;
      }
      @media (max-width: 599px) {
        li.row {
          grid-template-columns: minmax(0, 1fr);
        }
        .row-side {
          justify-content: flex-start;
        }
      }
      /* no-hidden-text D3: an unbroken mission name wraps; the count stays beside it. */
      h3.group-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        min-width: 0;
        overflow-wrap: anywhere;
        margin: var(--sp-3) 0 var(--sp-2);
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
        color: var(--muted);
      }
      h3.group-head sl-badge {
        flex: none;
      }
      h3.group-head:first-child {
        margin-top: 0;
      }
      .more {
        margin-top: var(--sp-3);
      }
      .not-listed {
        margin: 0 0 var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* Last, so it wins over the base row and toolbar rules above (same specificity). */
      @container (max-width: 34rem) {
        li.row {
          grid-template-columns: minmax(0, 1fr);
        }
        .row-side {
          justify-content: flex-start;
        }
        .toolbar .search {
          flex-basis: 100%;
        }
        .toolbar sl-select,
        .toolbar .group {
          flex: 1 1 calc(50% - var(--sp-3));
          min-width: 0;
        }
      }

    `];j([R({type:Boolean})],E.prototype,"active",2);j([d()],E.prototype,"toolbar",2);j([d()],E.prototype,"items",2);j([d()],E.prototype,"total",2);j([d()],E.prototype,"nextOffset",2);j([d()],E.prototype,"phase",2);j([d()],E.prototype,"listBusy",2);j([d()],E.prototype,"error",2);j([d()],E.prototype,"openKey",2);j([d()],E.prototype,"openItem",2);j([d()],E.prototype,"doc",2);j([d()],E.prototype,"panePhase",2);j([d()],E.prototype,"paneError",2);j([d()],E.prototype,"narrow",2);j([d()],E.prototype,"drawerOpen",2);E=j([W("hud-documents")],E);function Sa(e,t=12){const s=e.removed.length;if(!s)return"";const i=e.removed.slice(0,t).map(n=>`${n.line.length>60?`${n.line.slice(0,59)}…`:n.line} (${n.why})`),a=s>t?`; +${s-t} more`:"";return`Removed ${s} line${s===1?"":"s"}: ${i.join("; ")}${a}`}const _a=e=>e?"Show cleaned":"Show original";var Ea=Object.defineProperty,Ca=Object.getOwnPropertyDescriptor,ae=(e,t,s,i)=>{for(var a=i>1?void 0:i?Ca(t,s):t,n=e.length-1,l;n>=0;n--)(l=e[n])&&(a=(i?l(t,s,a):l(a))||a);return i&&a&&Ea(t,s,a),a};let M=class extends te{constructor(){super(...arguments),this.appId="",this.open=!1,this.view=null,this.error="",this.original=!1}disconnectedCallback(){super.disconnectedCallback(),this.abort?.abort()}willUpdate(e){e.has("appId")&&e.get("appId")!==void 0&&(this.abort?.abort(),this.view=null,this.error="",this.original=!1,this.open&&this.load())}async load(){this.abort=new AbortController;try{this.view=await b.applications.jd(this.appId,{signal:this.abort.signal})}catch(e){T(e)||(this.error="Could not load the JD.")}}toggle(){this.open=!this.open,this.open&&!this.view&&this.load()}render(){const e=this.view,t=e?Sa(e):"";return r`<div class="bar">
        <button type="button" class="btn sm" aria-expanded=${this.open?"true":"false"} aria-controls="jd" data-testid="jd-view-toggle" @click=${this.toggle}>JD</button>
        ${this.open&&e?.original!=null?r`<span class="hint" data-testid="jd-state">${this.original?"Original":"Cleaned"}</span>·<button
                type="button"
                class="btn sm"
                aria-pressed=${this.original?"true":"false"}
                data-testid="jd-original"
                @click=${()=>this.original=!this.original}
              >${_a(this.original)}</button>`:o}
        ${this.open&&t?r`<hud-info-tip label="What was removed" text=${t} data-testid="jd-removed"></hud-info-tip>`:o}
      </div>
      ${this.open?r`<pre id="jd" tabindex="0" aria-label="Job description" data-testid="jd-text">${this.error||(e?this.original&&e.original!=null?e.original:e.text:"Loading…")}</pre>`:o}`}};M.styles=[V,I`
      :host {
        display: block;
      }
      .bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--sp-2);
        margin-block-start: var(--sp-2);
      }
      .btn {
        min-height: 24px;
      }
      pre {
        margin: var(--sp-2) 0 0;
        max-height: 16rem;
        overflow: auto;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font: var(--fs-sm) / var(--lh-body, 1.5) var(--font);
        color: var(--text);
        background: var(--panel-2);
        border: 1px solid var(--line-1);
        border-radius: var(--radius);
        padding: var(--sp-2);
      }
      pre:focus-visible {
        outline: var(--focus-outline);
      }
    `];ae([R({attribute:"app-id"})],M.prototype,"appId",2);ae([d()],M.prototype,"open",2);ae([d()],M.prototype,"view",2);ae([d()],M.prototype,"error",2);ae([d()],M.prototype,"original",2);M=ae([W("hud-jd-view")],M);const Aa=120,ja="Use 1 to 120 characters on one line, with a letter or digit.";function Da(e,t,s){const i=e.trim(),a=[...i].length;if(a===0||a>Aa||/[\u0000-\u001f\u007f-\u009f]/.test(i)||!/[A-Za-z0-9]/.test(i))return{ok:!1,error:ja};if(i===t.trim())return{ok:"same"};const n=i.toLowerCase();return s.some(l=>l.trim().toLowerCase()===n)?{ok:!1,error:"Another mission already has this name."}:{ok:!0,name:i}}const Le={phase:"idle"};function Ta(e,t){if(e.phase==="saving")return t.type==="saved"?Le:t.type==="failed"?{phase:"editing",text:e.text,error:t.message,failed:!0}:e;if(e.phase==="idle")return t.type==="start"?{phase:"editing",text:t.current,error:null,failed:!1}:e;switch(t.type){case"input":return{phase:"editing",text:t.text,error:null,failed:!1};case"cancel":return Le;case"submit":{const s=Da(e.text,t.current,t.others);return s.ok==="same"?Le:s.ok===!1?{...e,error:s.error,failed:!1}:{phase:"saving",text:s.name}}default:return e}}function Ra(e){let t="";for(const s of e)/[A-Za-z0-9]/.test(s)?t+=s:s==="+"?t+="plus":t&&!t.endsWith("-")&&(t+="-");return t.replace(/-+$/,"")}function qa(e){const t=(e.pdf||"").split("/").pop()??"",s=(e.slug??"").trim();if(!s)return t;const i=`-${s}-Resume.pdf`,a=Ra(e.job??"");if(!a||!t.endsWith(i))return t;const n=t.slice(0,-i.length);return n?`${n}-${a}-Resume.pdf`:t}const Fa=80,Pa=80;function ls(e,t,s){const i=`Use at most ${s} characters on one line.`;if(/[\u0000-\u001f\u007f-\u009f]/.test(e.replace(/ /g,"")))return{ok:!1,error:i};const a=e.split(/\s+/).filter(Boolean).join(" ");return[...a].length>s?{ok:!1,error:i}:a===(t??"").trim()?{ok:"same"}:{ok:!0,value:a||null}}function Oa(e,t){const s=ls(e,t,Fa);return s.ok===!0?{ok:!0,company:s.value}:s}function La(e,t){const s=ls(e,t,Pa);return s.ok===!0?{ok:!0,role:s.value}:s}function za(e){const t=e.company?.trim();return t?{text:t,guess:e.company_by==="guess",empty:!1}:{text:"Add company",guess:!1,empty:!0}}function Ia(e){const t=e.role?.trim();return t?{text:t,ai:!!e.role_ai&&e.role_by!=="user",empty:!1}:{text:"Add role",ai:!1,empty:!0}}const Na={jd_title:"From the job title",profile:"From your profile",fixed:"Fixed in build options"};function Pt(e){const t=e?.headline_origin?Na[e.headline_origin]:void 0;if(!t)return null;const s=(e?.headline_removed??[]).filter(i=>i.trim());return s.length?`${t} · ${s.join(", ")} left out: not in your profile`:t}const Ot="Summary: matched to the job title";function Ba(e){const t=e?.summary_fit_refused?.trim()||null;switch(e?.summary_origin){case"role_swap":return{text:Ot,ai:!1,refused:t};case"claude":return{text:`${Ot} · polished by Claude`,ai:!0,refused:null};case"profile":{const s=e.summary_note?.trim();return{text:s?`Summary: as written · ${s}`:"Summary: as written",ai:!1,refused:t}}default:return null}}var Ma=I`
  :host {
    --color: var(--sl-panel-border-color);
    --width: var(--sl-panel-border-width);
    --spacing: var(--sl-spacing-medium);
  }

  :host(:not([vertical])) {
    display: block;
    border-top: solid var(--width) var(--color);
    margin: var(--spacing) 0;
  }

  :host([vertical]) {
    display: inline-block;
    height: 100%;
    border-left: solid var(--width) var(--color);
    margin: 0 var(--spacing);
  }
`,De=class extends xs{constructor(){super(...arguments),this.vertical=!1}connectedCallback(){super.connectedCallback(),this.setAttribute("role","separator")}handleVerticalChange(){this.setAttribute("aria-orientation",this.vertical?"vertical":"horizontal")}};De.styles=[ws,Ma];Ut([R({type:Boolean,reflect:!0})],De.prototype,"vertical",2);Ut([$s("vertical")],De.prototype,"handleVerticalChange",1);De.define("sl-divider");var Ha=Object.defineProperty,Ua=Object.getOwnPropertyDescriptor,u=(e,t,s,i)=>{for(var a=i>1?void 0:i?Ua(t,s):t,n=e.length-1,l;n>=0;n--)(l=e[n])&&(a=(i?l(t,s,a):l(a))||a);return i&&a&&Ha(t,s,a),a};const ze=["generated","applied","interview","offer","rejected","archived"],Ga=350,Va=200,Lt="bullmastiff.missions.compact",de=4,Wa=/^#\/?resumes(\?|$)/,Ka=()=>es(typeof location>"u"?"":location.hash)??gi()??{...Z,stages:[...Z.stages]},Ja=15e3,Qa={jd:{label:"Job description",placeholder:"Paste the full job description here...",sub:"keyword match before build"},brief:{label:"Describe the resume you want",placeholder:'Describe the resume to build, e.g. "Backend-leaning resume for platform roles: emphasize Node.js, Go, Rust and Docker, 1 page." It only picks and orders what is already in your profile.',sub:"skills recognized in your brief"}},Q=e=>qa(e),pe=e=>e.tutorial===!0,Se=e=>pe(e)?`${Gt}?v=${e.updated_ms}`:`${Vt.pdf(e.id)}?v=${e.updated_ms}`,ye=e=>pe(e)?Gt:Vt.download(e.id),zt=(e,t=!0)=>`${Se(e)}#view=FitH&navpanes=0${t?"":"&toolbar=0"}`,Ya=480,Xa=560,It="Settings → Profile",ce=e=>e.report,Nt={company:{name:"Company",icon:"briefcase",tip:"Gmail tracking uses it to match application emails to this mission. Empty clears it. Esc cancels.",label:e=>{const t=za(e);return{text:t.text,empty:t.empty,mark:t.guess?{id:"guess",text:"guess",title:"Guessed from the mission name"}:null}},check:(e,t)=>{const s=Oa(e,t);return s.ok===!0?{ok:!0,value:s.company}:s}},role:{name:"Role",icon:"person-badge",tip:"The role becomes the resume headline on the next build. Ranks your profile does not show are left out. Empty clears it. Esc cancels.",label:e=>{const t=Ia(e);return{text:t.text,empty:t.empty,mark:t.ai?{id:"ai",text:"AI",title:"Read from the job description by Claude"}:null}},check:(e,t)=>{const s=La(e,t);return s.ok===!0?{ok:!0,value:s.role}:s}}},Za=e=>e.report?.document??[],Ie=(e,t)=>{const s=e.flatMap(([i,a])=>(a??[]).map(n=>({tone:i,k:n})));return s.length?r`${s.map(({tone:i,k:a})=>r`<hud-chip class="chip" tone=${i} title="${a.term} · ×${a.count} in JD">${a.surface}${a.count>1?r`<small>×${a.count}</small>`:o}</hud-chip>`)}`:r`<span class="none">${t}</span>`};let p=class extends Wt{constructor(){super(...arguments),this.apps=[],this.renameState={phase:"idle"},this.renameId=null,this.fieldEdit=null,this.fieldSaved=null,this.stats=null,this.loaded=!1,this.profileEmpty=!1,this.loadError="",this.active=null,this.view="missions",this.runs=[],this.follow=null,this.filter=Ka(),this.qDraft=this.filter.q,this.windowSize=O,this.painted=de,this.filtersOpen=!1,this.denseList=yi(Lt),this.now=Date.now(),this.applyDoc=null,this.applyDocFailed=!1,this.applyLive=new _e(this,we),this.applyTrigger=null,this.applyDocSeq=0,this.openSeen=k.openRequest.get(),this.url="",this.text="",this.job="",this.jobAuto="",this.headline="",this.pages="",this.mode="jd",this.panel="none",this.scan=null,this.scanState="idle",this.launching=!1,this.launchError=null,this.jobError="",this.textError="",this.batch=null,this.batchName="",this.batchChecked=new Set,this.batchBusy=!1,this.batchError="",this.docTab="pdf",this.editing=null,this.editBusy=!1,this.editError="",this.rebuilding=null,this.buildState=null,this.rebuildReq=null,this.rebuildRuns=new Map,this.allState=null,this.rebuildAll=new zs({rebuild:async e=>{const t=await b.applications.rebuild(e);return C.track(t.run_id,!1),t},wait:e=>this.waitRun(e),onChange:e=>this.allState=e}),this.optsFor=null,this.optsDraft={},this.optsSaved={},this.optsProfile=null,this.optsLoading=!1,this.optsSaving=!1,this.optsError="",this.optsLoadFailed=!1,this.launchSections={},this.notesDraft=new Map,this.asking=ot.get(),this.beside=lt.get(),this.first="Your",this.compact=!1,this.previewW=0,this.sizeWatch=typeof ResizeObserver=="function"?new ResizeObserver(e=>{for(const t of e){const s=t.borderBoxSize?.[0]?.inlineSize??t.contentRect.width;s&&(t.target===this?this.compact=s<=700:this.previewW=s)}}):null,this.watchedPreview=null,this.offs=[],this.scanTimer=null,this.scanSeq=0,this.launchedUrl=null,this.refreshTimer=null,this.ticker=null,this.viewerReturn=null,this.refreshing=null,this.refreshAgain=null,this.onRefresh=()=>{this.refresh(),this.view==="documents"&&this.documents()?.load()},this.beforeTutorial=null,this.shownBuild=null,this.onSandbox=e=>{this.sandboxChanged(e.detail?.on===!0)},this.hiddenWatch=new MutationObserver(()=>{this.hidden?this.launchError=null:this.updateComplete.then(()=>this.afterShown())}),this.qTimer=null,this.listScroll=0,this.revealId=null,this.fadeFrame=0,this.memo=null,this.onResize=()=>this.sizeList(),this.onOutside=e=>{const t=this.renderRoot.querySelector('[data-testid="missions-filter"]');t&&!e.composedPath().includes(t)&&(this.filtersOpen=!1)},this.genSeq=0,this.paintFrame=0}get crowded(){return this.compact||this.tight}get tight(){return this.previewW>0&&(this.previewW<=Ya||this.asking&&this.previewW<Xa)}connectedCallback(){super.connectedCallback(),this.offs.push(ks(this,["mission","missions_filter","new_mission"],()=>this.loaded,e=>e.kind==="missions_filter"?this.filterFromAssistant(e):e.kind==="new_mission"?this.openJdPanel((e.text??"").slice(0,120)).then(()=>!0):this.gotoMission(e))),window.addEventListener("resize",this.onResize),this.offs.push(ot.subscribe(e=>this.asking=e)),this.offs.push(lt.subscribe(e=>this.beside=e)),this.offs.push(dt.subscribe(e=>{e.stage==="resumes"&&!e.item&&this.active&&this.syncAssistantItem()})),this.hiddenWatch.observe(this,{attributes:!0,attributeFilter:["hidden"]}),this.sizeWatch?.observe(this),window.addEventListener(L.refresh,this.onRefresh),window.addEventListener(L.sandbox,this.onSandbox),$.active.get()&&this.keepAside(),this.offs.push(C.runs.subscribe(e=>this.runs=e),C.follow.subscribe(e=>this.follow=e),C.onFinished(e=>(this.onFinished(e),!0)),$e("/",e=>{this.hidden||(e.preventDefault(),this.setView("missions"),this.updateComplete.then(()=>this.urlInput?.focus()))}),$e("f",e=>this.onF(e)),$e("F",e=>this.onF(e))),this.runs=C.runs.get(),this.follow=C.follow.get(),this.refreshTimer=setInterval(()=>{!this.hidden&&document.visibilityState==="visible"&&(this.refresh(),C.poll())},Ja),this.ticker=setInterval(()=>{this.runs.some(K)&&(this.now=Date.now())},1e3),this.refresh(),C.poll(),this.loadAccount(),$.active.get()||k.init(),this.loadApplyDoc(),this.offs.push(k.onFinished(()=>{this.loadApplyDoc()}),k.openRequest.subscribe(e=>{e!==this.openSeen&&(this.openSeen=e,this.updateComplete.then(()=>this.renderRoot.querySelector("hud-apply-card")?.show("activity")))})),k.openRequest.get()!==this.openSeen&&(this.openSeen=k.openRequest.get(),this.updateComplete.then(()=>this.renderRoot.querySelector("hud-apply-card")?.show("activity")))}disconnectedCallback(){super.disconnectedCallback(),this.hiddenWatch.disconnect(),this.sizeWatch?.disconnect(),this.watchedPreview=null,window.removeEventListener(L.refresh,this.onRefresh),window.removeEventListener(L.sandbox,this.onSandbox),window.removeEventListener("resize",this.onResize),document.removeEventListener("pointerdown",this.onOutside,!0),this.qTimer&&clearTimeout(this.qTimer);for(const e of this.offs)e();this.offs=[],this.refreshTimer&&clearInterval(this.refreshTimer),this.ticker&&clearInterval(this.ticker),Ne("application",null)}syncAssistantItem(){if(dt.get().stage!=="resumes")return;const e=this.apps.find(t=>t.id===this.active);Ss(e?{kind:"application",id:e.id,label:e.job}:null)}syncMenuAria(){for(const e of this.renderRoot.querySelectorAll("sl-menu-item[data-aria-disabled]"))(e.updateComplete??Promise.resolve()).then(()=>{const t=e.dataset.ariaDisabled??"false";e.getAttribute("aria-disabled")!==t&&e.setAttribute("aria-disabled",t)})}updated(e){if(this.syncMenuAria(),(e.has("active")||e.has("apps"))&&this.syncAssistantItem(),e.has("notesDraft")||e.has("apps")){const a=new Set([...this.notesDraft].filter(([n,l])=>l!==(this.apps.find(c=>c.id===n)?.notes??"")).map(([n])=>n));for(const n of _s.get())n.startsWith("application:")&&!a.has(n.slice(12))&&ct("application",n.slice(12),!1);for(const n of a)ct("application",n,!0)}const t=this.runs.find(a=>a.id===this.follow&&K(a)),s=t?`${t.id}@${t.started_ms}`:null;t&&s!==this.shownBuild&&(this.shownBuild=s,v("resumes:build-started")),this.toggleAttribute("asking",this.asking),this.toggleAttribute("asking-side",this.asking&&this.beside),this.toggleAttribute("data-narrow",this.compact),e.has("filtersOpen")&&(this.filtersOpen?document.addEventListener("pointerdown",this.onOutside,!0):document.removeEventListener("pointerdown",this.onOutside,!0)),e.has("compact")&&!this.compact&&(this.filtersOpen=!1),this.sizeList(),this.revealId&&this.revealNow(),this.syncFades();const i=this.renderRoot.querySelector(".preview-panel");i&&i!==this.watchedPreview&&(this.watchedPreview&&this.sizeWatch?.unobserve(this.watchedPreview),this.watchedPreview=i,this.sizeWatch?.observe(i)),e.has("route")&&this.loaded&&this.refresh()}willUpdate(e){e.has("route")&&this.followRoute()}followRoute(){const e=Es(this.route);if(e.view!=="generate"&&this.genSeq++,e.view==="generate"){this.openGenerated(e.id,e.intent);return}const t=e.view==="documents"&&this.view==="documents";if(this.view=e.view,e.view==="missions"&&!$.active.get()){const s=es(location.hash);s&&!We(s,this.filter)?this.applyFilter(s):this.updateComplete.then(()=>this.persistFilter())}if(t&&this.updateComplete.then(()=>this.documents()?.load()),e.view==="documents"&&e.kind&&e.id){const{kind:s,id:i}=e;this.updateComplete.then(()=>this.documents()?.open(s,i))}}documents(){return this.renderRoot.querySelector("hud-documents")}setView(e){e!==this.view&&(this.genSeq++,this.view=e,X(e==="documents"?"#/resumes/documents":this.missionsHash()),e==="missions"&&this.updateComplete.then(()=>this.afterShown()),f(e==="documents"?"Documents: every letter, answer and email in one list":"Missions"),e==="documents"&&this.updateComplete.then(()=>v("documents:view-opened")))}async goToMissions(){this.setView("missions"),this.loaded||await this.refresh();const e=this.apps[0];e&&this.openApp(e.id);for(let t=0;t<20;t++){await this.updateComplete;const s=e?this.renderRoot.querySelector('[data-testid="generate-btn"]'):this.urlInput;if(s?.getClientRects().length&&(s.focus(),this.renderRoot instanceof ShadowRoot&&this.renderRoot.activeElement===s))return;await new Promise(i=>requestAnimationFrame(i))}}async openGenerated(e,t){const s=++this.genSeq,i=()=>X(this.view==="documents"?"#/resumes/documents":this.missionsHash());let a;try{a=await b.documents.get(e)}catch(c){if(T(c)||s!==this.genSeq)return;S.show({message:"That document no longer exists",variant:"error",key:"deep-link"}),i();return}if(this.loaded||await this.refresh(),s!==this.genSeq)return;const n=a.app_id?this.apps.find(c=>c.id===a.app_id):void 0;if(!n){S.show({message:"Its mission was deleted: open it from Documents",variant:"error",key:"deep-link"}),i();return}this.view="missions",this.openApp(n.id),X(this.missionsHash()),await this.updateComplete;const l=this.renderRoot.querySelector("hud-generator");l&&(l.app=n),await l?.openDocument?.(e,t)}onF(e){this.hidden||this.view==="documents"||(e.preventDefault(),this.viewer?.open?this.closeViewer():this.openViewer())}async loadAccount(){try{const e=await b.account.get(),s=(e.account?.name??e.suggested?.name??"").trim().split(/\s+/)[0];s&&(this.first=s)}catch{}}keepAside(){if(this.beforeTutorial)return;const e=this;this.beforeTutorial=Object.fromEntries(p.KEPT.map(t=>[t,e[t]])),Object.assign(e,p.BLANK,{notesDraft:new Map})}async sandboxChanged(e){if(this.scanTimer&&clearTimeout(this.scanTimer),this.qTimer&&clearTimeout(this.qTimer),this.scanSeq++,this.viewer?.open&&this.closeViewer(),this.listScroll=0,e)this.keepAside();else{const t=this.beforeTutorial;this.beforeTutorial=null,t&&Object.assign(this,t),this.rebuilding=null,this.renderRoot.querySelector("hud-generator")?.dismiss(),this.renderRoot.querySelector("hud-apply-card")?.dismiss(),this.renderRoot.querySelector("hud-apply-details")?.dismiss(),this.updateComplete.then(()=>this.persistFilter())}this.apps=[],this.loaded=!1,this.applyDocSeq++,this.applyDoc=null,e&&(this.renderRoot.querySelector("hud-apply-card")?.dismiss(),this.renderRoot.querySelector("hud-apply-details")?.dismiss(),this.loadApplyDoc()),this.refreshing&&await this.refreshing,await this.refresh(),C.poll()}refresh(){return this.refreshing?(this.refreshAgain??=this.refreshing.then(()=>(this.refreshAgain=null,this.refresh())),this.refreshAgain):(this.refreshing=(async()=>{try{const e=$.active.get(),[t,s]=await Promise.all([b.applications.list(),b.stats()]);if(e!==$.active.get())return;this.apps=t,this.stats=s,Y(L.stats,{stats:s}),this.loaded=!0,this.loadError="",this.active&&!t.some(i=>i.id===this.active)&&(this.active=null),this.loadBuildState(e),this.checkProfile(e,t.length)}catch(e){if(T(e))return;this.loadError=e instanceof Error?e.message:String(e)}finally{this.refreshing=null}})(),this.refreshing)}async checkProfile(e,t){if(t>0||e){this.profileEmpty=!1;return}try{const s=await b.profile.doc();e===$.active.get()&&!this.apps.length&&(this.profileEmpty=Cs(s))}catch{this.profileEmpty=!1}}async loadBuildState(e){try{const t=await b.applications.buildState();e===$.active.get()&&(this.buildState=t)}catch{}}isStale(e){return!pe(e)&&this.buildState?.items[e.id]?.stale===!0}staleWhy(e){return this.buildState?.items[e.id]?.reason==="options"?"options":"profile"}staleIds(){return this.apps.filter(e=>this.isStale(e)).map(e=>e.id)}isBuilding(e){return this.rebuildReq===e.id||this.rebuilding?.app===e.id?!0:Ws(this.runs,e.id)}async waitRun(e){let t=0;for(;;){if(!this.isConnected)return{status:"gone"};const s=await b.runs.get(e).catch(()=>null);if(s&&(s.status==="done"||s.status==="failed"))return{status:s.status,error:s.error};if(t=s?0:t+1,t>=30)return{status:"failed",error:"its build could not be followed (is the server running?); rebuild it on its own"};await new Promise(i=>setTimeout(i,1e3))}}async startRebuildAll(){const e=this.staleIds();if(!e.length||this.allState?.running)return;const t=this.rebuildAll.start(e);await this.updateComplete,this.renderRoot.querySelector('[data-testid="rebuild-all-cancel"]')?.focus();const s=await t,i=this.shadowRoot?.activeElement?.closest?.(".rebuild-all")!=null||this.shadowRoot?.activeElement==null;await this.refresh();const a=vt(s);if(f(a),i&&(await this.updateComplete,(this.renderRoot.querySelector('[data-testid="rebuild-all-stale"]')??this.renderRoot.querySelector("#h-log"))?.focus()),s.failed.length){const n=s.failed[0],l=this.apps.find(h=>h.id===n.id)?.job??n.id,c=s.failed.length>1?` (and ${s.failed.length-1} more; see Activity)`:"";S.show({message:`${a}. ${l}: ${n.error}${c}`,variant:"error",key:"rebuild-all"})}else S.show({message:a,variant:s.cancelled?"info":"ok",key:"rebuild-all"})}async loadApplyDoc(){const e=++this.applyDocSeq;try{const t=await b.apply.missions();if(e!==this.applyDocSeq)return;this.applyDoc=t&&Array.isArray(t.missions)?t:null,this.applyDocFailed=!this.applyDoc,As(this.applyDoc)}catch(t){e===this.applyDocSeq&&!T(t)&&(this.applyDocFailed=!0)}}async onFinished(e){this.rebuilding=null,await this.refresh();for(const t of e)if(t.status==="done")js()||f(`Build complete: ${t.job}`),t.id===this.follow&&t.app_id&&this.openApp(t.app_id),this.updateComplete.then(()=>v("resumes:build-done")),t.id===this.follow&&this.launchedUrl&&this.url.trim()===this.launchedUrl&&(this.url="",this.launchedUrl=null),(this.hidden||t.id!==this.follow)&&S.show({message:`Build complete: ${t.job}`,variant:"ok",key:`run-${t.id}`});else{const s=/paste/i.test(t.error??"")||/^https?:/i.test(t.job??""),i=`${t.job}: ${t.error??"build failed"}`;if(f(`Build failed: ${t.job}`),t.id===this.follow&&this.launchedUrl)this.launchError={message:i,pasteJd:s,job:/^https?:/i.test(t.job??"")?"":t.job},await this.updateComplete,this.urlInput.focus();else{const a=this.apps.find(n=>n.id===this.rebuildRuns.get(t.id));S.show({message:i,variant:"error",key:`run-${t.id}`,...a?{action:{label:"Retry",run:()=>{this.rebuild(a)}}}:s?{action:{label:"Paste JD instead",run:()=>{this.openJdPanel(/^https?:/i.test(t.job??"")?"":t.job)}}}:{}})}this.rebuildRuns.delete(t.id)}}async gotoMission(e){if(!e.id||!this.apps.some(s=>s.id===e.id))return!1;if(this.openApp(e.id),await this.updateComplete,e.line){await this.showTab("edit");const s=this.renderRoot.querySelector(`.doc-line[data-line-id="${CSS.escape(e.line)}"]`);if(s)return s.scrollIntoView?.({block:"center"}),s.focus({preventScroll:!0}),!0}return this.revealId=null,this.scrollToCard(e.id,"center"),this.renderRoot.querySelector(`[data-app-id="${CSS.escape(e.id)}"] [data-testid="open-btn"]`)?.focus({preventScroll:!0}),!0}openApp(e,t=!0){this.apps.some(s=>s.id===e)&&(this.active!==e&&(this.editing=null,this.renameState={phase:"idle"}),this.active=e,t&&(this.growTo(e),this.revealId=e),this.updateComplete.then(()=>v("resumes:opened")))}setPanel(e,t){if(e==="jd"&&t){const s=this.panel!=="jd"||this.mode!==t;t!==this.mode&&this.text&&(this.text="",this.scan=null,this.scanState="idle"),this.mode=t,this.panel=s?"jd":"none",s&&this.updateComplete.then(()=>this.textInput?.focus());return}this.panel=this.panel===e?"none":e,this.panel==="batch"&&this.updateComplete.then(()=>v("resumes:batch-opened"))}async openJdPanel(e){this.mode="jd",this.panel="jd",e&&(this.job=e),this.url="",this.launchError=null,await this.updateComplete,this.textInput?.focus()}onText(e){if(this.text=e,this.textError="",this.mode==="jd"&&this.job===this.jobAuto){const t=Vs(e);this.job=t,this.jobAuto=t,t&&(this.jobError="")}this.scanTimer&&clearTimeout(this.scanTimer),this.scanTimer=setTimeout(()=>{this.runScan()},Ga)}async runScan(){const e=this.text;if(!e.trim()){this.scan=null,this.scanState="idle";return}const t=++this.scanSeq;this.scanState="scanning…";try{const s=await b.analyze({jd:e});if(t!==this.scanSeq)return;this.scan=s,this.scanState="locked",await this.updateComplete,v("resumes:scanned")}catch(s){if(t!==this.scanSeq)return;this.scanState=`scan failed: ${s instanceof Error?s.message:String(s)}`}}async launch(e){if(e?.preventDefault(),this.launching)return;this.launchError=null;const t=Ms({url:this.url,text:this.text,job:this.job,mode:this.mode,panelOpen:this.panel==="jd",headline:this.headline,pages:this.pages,sections:this.launchSections});if(!t.ok){t.field==="job"?(this.jobError=t.message,this.panel!=="jd"&&(this.panel="jd"),await this.updateComplete,this.jobInput?.focus()):t.field==="text"?(this.textError=t.message,await this.updateComplete,this.textInput?.focus()):(this.launchError={message:t.message,pasteJd:!1,job:""},await this.updateComplete,this.urlInput.focus());return}this.launching=!0;try{await C.enqueue(t.body),this.panel="none",this.launchSections={},this.launchedUrl=t.body.url??null,t.body.url||(this.text="",this.job="",this.jobAuto="",this.scan=null,this.scanState="idle"),f("Build started")}catch(s){this.launchError={message:s instanceof Error?s.message:String(s),pasteJd:!1,job:""},await this.updateComplete,this.urlInput.focus()}finally{this.launching=!1}}async onBatchFile(e){const t=e.target,s=t.files?.[0];if(s){if(this.batchError="",s.size>512*1024){this.batchError="That file is over 512 KB.";return}try{const i=await b.batch.parse({text:await s.text()});this.batch=i,this.batchChecked=new Set(i.valid),this.batchName=s.name,this.updateComplete.then(()=>v("resumes:batch-parsed"))}catch(i){this.batchError=`Could not read the file: ${i instanceof Error?i.message:String(i)}`}t.value=""}}async processBatch(e){if(!this.batchBusy){if(!e.length){this.batchError="Select at least one link.";return}this.batchBusy=!0,this.batchError="";try{const t=await b.batch.start({urls:e});if(t.queued.forEach((s,i)=>C.track(s.run_id,i===0&&!K(C.get(C.follow.get())??{status:"done"}))),t.queued.length){Y(L.activityOpen,{runId:t.queued[0]?.run_id});const s=`Queued ${t.queued.length} build${t.queued.length>1?"s":""} (2 run in parallel)`;S.show({message:s,variant:"ok",key:"batch"}),f(s),this.updateComplete.then(()=>v("resumes:batch-queued"))}t.rejected.length&&(this.batchError=`${t.rejected.length} not queued: ${t.rejected[0]?.error??""}`)}catch(t){this.batchError=`Batch failed: ${t instanceof Error?t.message:String(t)}`}finally{this.batchBusy=!1}}}async setStatus(e,t){try{await b.applications.update(e.id,{status:t}),f(`${e.job}: ${t}`)}catch(s){S.show({message:`Status update failed: ${s instanceof Error?s.message:String(s)}`,variant:"error",key:`status-${e.id}`,action:{label:"Retry",run:()=>{this.setStatus(e,t)}}})}await this.refresh()}renameOf(e){return this.renameId===e.id?this.renameState:{phase:"idle"}}renameEvent(e,t){return this.renameId=e.id,this.renameState=Ta(this.renameOf(e),t),this.renameState}focusRename(){this.updateComplete.then(()=>{const e=this.renderRoot.querySelector('[data-testid="rename-input"]')??this.renderRoot.querySelector('[data-testid="rename-btn"]');e?.focus(),e instanceof HTMLInputElement&&e.select()})}startRename(e){this.renameOf(e).phase==="idle"&&(this.renameEvent(e,{type:"start",current:e.job}),this.focusRename())}cancelRename(e){this.renameEvent(e,{type:"cancel"}).phase==="idle"&&this.focusRename()}async submitRename(e,t=!0){if(this.renameOf(e).phase!=="editing")return;const i=this.apps.filter(n=>n.id!==e.id).map(n=>n.job),a=this.renameEvent(e,{type:"submit",current:e.job,others:i});if(a.phase==="editing")return this.focusRename();if(a.phase!=="saving")return t?this.focusRename():void 0;try{await b.applications.update(e.id,{job:a.text,expect_job:e.job}),this.renameId===e.id&&this.renameEvent(e,{type:"saved"}),f(`Renamed to ${a.text}`),await this.refresh(),t&&this.active===e.id&&this.focusRename()}catch(n){const l=n instanceof Error?n.message:String(n);this.renameId===e.id&&this.active===e.id?(this.renameEvent(e,{type:"failed",message:l}),this.focusRename()):S.show({message:`Rename not saved: ${l}`,variant:"error",key:`rename-${e.id}`}),this.refresh()}}async saveNotes(e,t){try{await b.applications.update(e.id,{notes:t});const s=new Map(this.notesDraft);s.delete(e.id),this.notesDraft=s,f("Notes saved"),await this.refresh()}catch(s){S.show({message:`Notes not saved: ${s instanceof Error?s.message:String(s)}`,variant:"error",key:`notes-${e.id}`,action:{label:"Retry",run:()=>{this.saveNotes(e,t)}}})}}async removeMission(e){try{await b.applications.remove(e.id),this.active===e.id&&(this.active=null),f(`Removed ${e.job}`),await this.refresh()}catch(t){S.show({message:`Delete failed: ${t instanceof Error?t.message:String(t)}`,variant:"error",key:`delete-${e.id}`,action:{label:"Retry",run:()=>{this.removeMission(e)}}})}}afterDownload(){setTimeout(()=>{this.refresh()},400),setTimeout(()=>{this.refresh()},1500)}afterEdit(e,t){e.run_id?(C.track(e.run_id),S.show({message:t,variant:"info",key:"edit"})):e.rebuild_pending&&(S.show({message:"Saved · this resume rebuilds again as soon as the current build finishes",variant:"info",key:"edit"}),setTimeout(()=>{C.poll()},1500)),f(t)}async sendEdit(e,t,s,i){if(!this.editBusy){this.editBusy=!0,this.editError="";try{const a=await b.edits.save({app_id:e.id,id:t.id,...t.raw!==void 0?{expected_old:t.raw}:{},...s});this.editing=null,(a.run_id||a.rebuild_pending)&&(this.rebuilding={app:e.id,id:t.id}),this.afterEdit(a,i),Y(L.linesChanged,{app:e.id,id:t.id}),await this.updateComplete,s.reset?v("resumes:edit-reset"):v("resumes:edit-saved")}catch(a){this.editError=a instanceof Error?a.message:String(a)}finally{this.editBusy=!1}}}async rebuild(e){if(!this.isBuilding(e)){this.rebuildReq=e.id;try{const t=await b.applications.rebuild(e.id);this.rebuildRuns.set(t.run_id,e.id),this.rebuilding={app:e.id,id:""},C.track(t.run_id),f(`Rebuilding ${e.job}…`)}catch(t){S.show({message:t instanceof Error?t.message:String(t),variant:"error",key:"rebuild",action:{label:"Retry",run:()=>{this.rebuild(e)}}})}finally{this.rebuildReq=null}}}async openOptions(e){this.optsFor=e.id,this.optsError="",this.optsLoadFailed=!1,this.optsDraft={},this.optsSaved={},this.optsLoading=!0;try{const[t,s]=await Promise.all([b.applications.options(e.id),this.optsProfile?Promise.resolve(null):b.resumeDefaults.get()]);s&&(this.optsProfile=s.profile),this.optsSaved=t.options??{},this.optsDraft={...this.optsSaved}}catch(t){T(t)||(this.optsError=t instanceof Error?t.message:String(t),this.optsLoadFailed=!0)}finally{this.optsLoading=!1}}closeOptions(){this.optsFor=null,this.updateComplete.then(()=>this.renderRoot.querySelector('[data-testid="build-options-btn"], [data-testid="preview-more"]')?.focus())}async saveOptions(e=!1){const t=this.apps.find(s=>s.id===this.optsFor);if(!(!t||this.optsSaving)){this.optsSaving=!0,this.optsError="";try{const s=e?null:pt(this.optsDraft),i=await b.applications.setOptions(t.id,s&&Object.keys(s).length?s:null);i.run_id&&(this.rebuildRuns.set(i.run_id,t.id),C.track(i.run_id)),this.afterEdit({run_id:i.run_id,rebuild_pending:i.rebuild_pending},`${i.label} · rebuilding`),this.closeOptions(),this.loadBuildState($.active.get())}catch(s){this.optsError=s instanceof Error?s.message:String(s)}finally{this.optsSaving=!1}}}async closeLine(e){this.editing=null,await this.updateComplete,this.renderRoot.querySelector(`.doc-line[data-line-id="${CSS.escape(e)}"]`)?.focus()}async openLine(e){this.active&&(this.editing={app:this.active,id:e.id,text:e.raw??e.text},this.editError="",await this.updateComplete,this.renderRoot.querySelector('[data-testid="line-text"]')?.focus(),v("resumes:edit-opened"))}openViewer(e){if(!this.current()){f("Open a mission first.");return}if(this.viewer.open)return;const s=this.shadowRoot;this.viewerReturn=e??s?.activeElement??document.activeElement,this.viewer.showModal(),this.updateComplete.then(()=>this.renderRoot.querySelector('[data-testid="viewer-close"]')?.focus())}closeViewer(){this.viewer?.open&&(document.fullscreenElement&&document.exitFullscreen().catch(()=>{}),this.viewer.close(),this.viewerReturn?.focus(),v("resumes:viewer-closed"))}stepViewer(e){const t=this.visible();if(!t.length)return;const s=t.findIndex(a=>a.id===this.active),i=s<0?t[e>0?0:t.length-1]:t[(s+e+t.length)%t.length];i&&this.openApp(i.id)}current(){return this.apps.find(e=>e.id===this.active)}visible(){const e=this.memo;if(e&&e.apps===this.apps&&e.filter===this.filter)return e.out;const t=hi(this.apps,this.filter,Date.now());return this.memo={apps:this.apps,filter:this.filter,out:t},t}missionsHash(){return $.active.get()?"#resumes":xt(this.filter)}persistFilter(){if($.active.get())return;vi(this.filter);const e=location.hash;this.hidden||this.view!=="missions"||!Wa.test(e)||X(xt(this.filter))}paintMore(){this.paintFrame||(this.paintFrame=requestAnimationFrame(()=>{this.paintFrame=0,this.painted+=de}))}applyFilter(e){const t=new Set(this.visible().slice(0,this.windowSize).map(i=>i.id));this.filter=e;const s=this.visible().slice(0,O).findIndex(i=>!t.has(i.id));this.painted=Math.max(de,s<0?O:s+de),this.qDraft=e.q,this.windowSize=O,this.listScroll=0,this.updateComplete.then(()=>{const i=this.listEl();i&&(i.scrollTop=0)})}setFilter(e){if(We(e,this.filter))return;const t=!ke(e).length&&ke(this.filter).length>0;this.applyFilter(e),this.persistFilter(),this.updateComplete.then(()=>{t?v("resumes:filters-cleared"):v("resumes:filtered")})}onSearch(e){this.qDraft=e,this.qTimer&&clearTimeout(this.qTimer),this.qTimer=setTimeout(()=>{this.qTimer=null,this.setFilter({...this.filter,q:e.slice(0,Ge)})},Va)}clearAll(){this.qTimer&&clearTimeout(this.qTimer),this.qTimer=null,this.setFilter(oi(this.filter)),f("Filters cleared"),this.keepFocus()}keepFocus(){this.updateComplete.then(()=>{const e=this.shadowRoot?.activeElement;(!e||!e.isConnected)&&this.renderRoot.querySelector('[data-testid="missions-search"]')?.focus()})}filterFromAssistant(e){this.setView("missions"),this.setFilter(ai({statuses:e.statuses,q:e.q,sort:e.sort,days:e.days}));const t=this.visible().length;return f(`Missions: ${bi(this.filter)}. ${kt(t,this.apps.length)}.`),!0}growTo(e){const t=this.visible().findIndex(s=>s.id===e);t>=this.windowSize&&(this.windowSize=Math.ceil((t+1)/O)*O),t>=this.painted&&(this.painted=t+1)}listEl(){return this.renderRoot.querySelector('[data-testid="mission-log"]')}cardEl(e){return this.renderRoot.querySelector(`[data-testid="mission-log"] [data-app-id="${CSS.escape(e)}"]`)}revealNow(){const e=this.revealId;!e||!this.cardEl(e)||(this.revealId=null,this.scrollToCard(e))}scrollToCard(e,t="nearest"){const s=()=>{const i=this.cardEl(e),a=this.listEl();if(!i||!a)return;const n=i.getBoundingClientRect(),l=a.getBoundingClientRect();(!(n.top>=l.top-1&&n.top+Math.min(n.height,48)<=l.bottom+1)||t==="center")&&i.scrollIntoView?.({block:t})};s(),requestAnimationFrame(()=>{s(),t="nearest"}),setTimeout(s,150),setTimeout(s,450)}sizeList(){const e=this.listEl();if(!e||this.hidden||this.view!=="missions")return;if(this.compact){e.style.removeProperty("--mlist-max");return}const t=this.closest("main"),s=e.getBoundingClientRect();if(!s.width)return;const i=t?t.getBoundingClientRect().top+t.clientHeight:window.innerHeight,a=s.top+(t?.scrollTop??0),n=Math.max(240,Math.floor(i-a-24));e.style.getPropertyValue("--mlist-max")!==`${n}px`&&e.style.setProperty("--mlist-max",`${n}px`)}syncFades(){const e=this.listEl(),t=e?.parentElement;if(!e||!t)return;const s=e.scrollTop>2,i=e.scrollTop+e.clientHeight<e.scrollHeight-2;t.dataset.moreAbove!==String(s)&&(t.dataset.moreAbove=String(s)),t.dataset.moreBelow!==String(i)&&(t.dataset.moreBelow=String(i))}onListScroll(e){this.listScroll=e.scrollTop,!this.fadeFrame&&(this.fadeFrame=requestAnimationFrame(()=>{this.fadeFrame=0,this.syncFades(),e.scrollTop>0&&e.scrollTop+e.clientHeight>=e.scrollHeight-160&&this.windowSize<this.visible().length&&(this.windowSize+=O)}))}afterShown(){if(this.hidden||this.view!=="missions")return;this.sizeList();const e=this.listEl();e&&this.listScroll&&e.scrollTop!==this.listScroll&&(e.scrollTop=this.listScroll),this.syncFades(),this.persistFilter()}onListKey(e){if(!["ArrowDown","ArrowUp","Home","End"].includes(e.key)||e.altKey||e.ctrlKey||e.metaKey)return;const t=e.composedPath()[0];if(!t?.matches?.('[data-testid="open-btn"]'))return;const s=t.closest("[data-app-id]")?.getAttribute("data-app-id"),i=this.visible(),a=i.findIndex(c=>c.id===s);if(a<0)return;e.preventDefault();const n=e.key==="Home"?0:e.key==="End"?i.length-1:a+(e.key==="ArrowDown"?1:-1),l=i[n];!l||n===a||this.focusCard(l.id)}async focusCard(e){this.growTo(e);for(let t=0;t<30;t++){await this.updateComplete;const s=this.cardEl(e)?.querySelector('[data-testid="open-btn"]');if(s&&(s.focus({preventScroll:!0}),this.shadowRoot?.activeElement===s))break;await new Promise(i=>requestAnimationFrame(i))}this.scrollToCard(e)}setDense(e){this.denseList=e,wi(Lt,e)}renderCommand(){const e=Qa[this.mode],t=this.panel==="jd",s=this.scan,i=Us(this.mode,!!this.url.trim());return r`<section class="panel command" aria-label="New build" data-tour="command" ?hidden=${this.view==="documents"}>
      <form autocomplete="off" novalidate @submit=${a=>{this.launch(a)}}>
        <div class="cmd-row">
          <label for="url" class="sr">Job link</label>
          <input
            id="url"
            type="url"
            data-testid="url-input"
            data-tutorial="resumes-link"
            maxlength="2000"
            placeholder=${this.compact?"Paste a job link":this.asking?"Paste a job link, press Enter":"Paste a job link (Greenhouse, Lever, Ashby or any careers page) and press Enter"}
            aria-invalid=${this.launchError?"true":"false"}
            aria-describedby=${this.launchError?"launch-error":o}
            .value=${this.url}
            @input=${a=>{this.url=a.target.value,this.launchError=null}}
            @keydown=${a=>{a.key==="Escape"&&a.target.blur()}}
          />
          <button class="btn ${this.warnProfile()?"":"primary"}" data-testid="launch-btn" data-tutorial="resumes-launch" type="submit" aria-busy=${this.launching?"true":"false"} ?disabled=${this.launching}>
            ${this.launching?r`<span class="spin" aria-hidden="true"></span>Launching…`:r`<sl-icon name="play-fill" aria-hidden="true"></sl-icon>Launch`}
          </button>
        </div>
        ${this.launchError?r`<div class="field-error" id="launch-error" data-testid="launch-error" role="alert">
              <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${this.launchError.message}</span>
              ${this.launchError.pasteJd?r`<button type="button" class="btn sm" @click=${()=>{this.openJdPanel(this.launchError?.job??"")}}>Paste JD instead</button>`:o}
            </div>`:o}
        <div class="cmd-tools">
          <div class="seg" role="group" aria-label="Start from">
          <button type="button" class="btn sm" data-testid="jd-toggle" data-tutorial="resumes-paste-jd" aria-expanded=${t&&this.mode==="jd"?"true":"false"} aria-controls="jd-panel" @click=${()=>this.setPanel("jd","jd")}>
            <sl-icon name="clipboard" aria-hidden="true"></sl-icon>Paste JD
          </button>
          <button
            type="button"
            class="btn sm"
            data-testid="brief-toggle"
            data-tutorial="resumes-brief"
            aria-expanded=${t&&this.mode==="brief"?"true":"false"}
            aria-controls="jd-panel"
            title="No job description? Describe the resume you want built"
            @click=${()=>this.setPanel("jd","brief")}
          ><sl-icon name="pencil" aria-hidden="true"></sl-icon><span>Describe<span class="long"> resume</span></span></button>
          <button type="button" class="btn sm" data-testid="batch-toggle" data-tutorial="resumes-batch" aria-expanded=${this.panel==="batch"?"true":"false"} aria-controls="batch-panel" @click=${()=>this.setPanel("batch")}>
            <sl-icon name="paperclip" aria-hidden="true"></sl-icon><span>Attach<span class="long"> .txt of links</span><span class="short"> links</span></span>
          </button>
          </div>
          <span class="keys hint"><span><kbd>/</kbd> focus</span><span><kbd>f</kbd> full screen</span><span><kbd>Esc</kbd> close</span></span>
        </div>
        <div class="expander" id="jd-panel" ?hidden=${!t}>
          <div class="jd-grid">
            <div class="field">
              <label class="field-label" for="jd">${e.label}</label>
              <textarea
                id="jd"
                class="field-input"
                data-size="lg"
                data-testid="jd-input"
                data-tutorial="resumes-text"
                placeholder=${e.placeholder}
                aria-invalid=${this.textError?"true":"false"}
                aria-describedby=${this.textError?"jd-error scan-sub":"scan-sub"}
                .value=${this.text}
                @input=${a=>this.onText(a.target.value)}
              ></textarea>
              ${this.textError?r`<p class="field-error" id="jd-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.textError}</p>`:o}
              <div class="scanline">
                <span class="big" data-testid="scan-match">${s?J(s.match_pct):"--"}</span>
                <span class="hint" id="scan-sub">${s?`${s.matched.length}/${s.total_terms} keywords · claimable ${J(s.claim_pct)}`:e.sub}</span>
                <span class="hint" role="status">${this.scanState==="idle"?"":this.scanState}</span>
              </div>
              <div class="chips" data-testid="scan-chips" aria-label="Keywords found">
                ${s?Ie([["ok",s.matched],["warn",s.cut],["bad",s.gaps]],"No known keywords found."):r`<span class="none">${this.mode==="brief"?"Describe the resume to scan.":"Paste a JD to scan."}</span>`}
              </div>
              ${s?r`<div class="hint">Green: on your resume · amber: in your profile, cut for space · red: gap (never added).</div>`:o}
            </div>
            <div class="jd-side">
              <div class="field">
              <label class="field-label" for="job">Job name <span class="opt">${i.note}</span></label>
              <input
                id="job"
                class="field-input"
                data-testid="job-input"
                data-tutorial="resumes-job"
                placeholder=${Hs}
                maxlength="120"
                aria-required=${i.required?"true":"false"}
                aria-invalid=${this.jobError?"true":"false"}
                aria-describedby=${this.jobError?"job-error job-help":"job-help"}
                .value=${this.job}
                @input=${a=>{this.job=a.target.value,this.jobError=""}}
              />
              <p class="field-help" id="job-help">Saved as ${Bs(this.job,this.first)}</p>
              ${this.jobError?r`<p class="field-error" id="job-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.jobError}</p>`:o}
              </div>
              <div class="field">
                <label class="field-label" for="headline">Headline override <span class="opt">(optional)</span></label>
                <input id="headline" class="field-input" data-testid="headline-input" placeholder="Auto-selected from your profile" maxlength="200" .value=${this.headline} @input=${a=>this.headline=a.target.value} />
              </div>
              <div class="field">
                <sl-radio-group
                  size="small"
                  label="Pages"
                  name="pages"
                  data-testid="pages-select"
                  .value=${this.pages||"auto"}
                  @sl-change=${a=>{const n=a.target.value;this.pages=n==="auto"?"":n}}
                >
                  <sl-radio-button value="auto">Auto</sl-radio-button>
                  <sl-radio-button value="1">1 page</sl-radio-button>
                  <sl-radio-button value="2">2 pages</sl-radio-button>
                  <sl-radio-button value="fit">Fit content</sl-radio-button>
                </sl-radio-group>
              </div>
              <details class="launch-options" data-testid="launch-options">
                <summary>Options <span class="opt">· ${ht({sections:this.launchSections})}</span></summary>
                <p class="field-help">
                  Sections for this resume only. Defaults: <a href="#settings-resume">Settings → Resume defaults</a>.<hud-info-tip
                    label="About resume sections"
                    text="Sections for this resume only; it keeps them on Rebuild. Your defaults are in Settings → Resume defaults."
                  ></hud-info-tip>
                </p>
                <div class="switches">
                  ${ut.map(a=>{const n=this.launchSections[a]!==!1,l=n&&!ft(this.launchSections,a);return r`<sl-switch size="small" data-testid="launch-section-${a}" .checked=${n} ?disabled=${l} @sl-change=${c=>this.launchSections=bt(this.launchSections,a,c.currentTarget.checked)}
                      >${mt[a]}${l?r`<span slot="help-text">The last content section stays on.</span>`:o}</sl-switch
                    >`})}
                </div>
              </details>
            </div>
          </div>
        </div>
      </form>
      <div class="expander" id="batch-panel" ?hidden=${this.panel!=="batch"}>
        <div class="batch-head">
          <input type="file" id="batch-file" data-testid="batch-file" accept=".txt,text/plain" hidden @change=${a=>{this.onBatchFile(a)}} />
          <button type="button" class="btn sm" data-testid="batch-choose" data-tutorial="resumes-batch-file" aria-describedby="batch-help batch-count" @click=${()=>this.batchInput?.click()}>
            <sl-icon name="paperclip" aria-hidden="true"></sl-icon>${this.batchName?"Choose another file":"Choose a .txt file"}
          </button>
          ${this.batchName?r`<sl-tooltip trigger="hover" content=${this.batchName}><hud-chip data-testid="batch-file-name"><sl-icon name="file-earmark-text" aria-hidden="true"></sl-icon>${this.batchName}</hud-chip></sl-tooltip>`:o}
          <sl-badge variant="neutral" pill id="batch-count" data-testid="batch-count">${this.batch?Ks(this.batch):"no file"}</sl-badge>
          <span class="hint batch-help" id="batch-help">One job link per line, or separated by commas · lines starting with <code>#</code> are skipped</span>
        </div>
        ${this.batch&&this.batch.valid.length?r`<div class="actions-row">
              <button type="button" class="btn sm primary" data-testid="batch-process-all" data-tutorial="resumes-batch-process" ?disabled=${this.batchBusy} @click=${()=>{this.processBatch(this.batch?.valid??[])}}>
                <sl-icon name="play-fill" aria-hidden="true"></sl-icon>Process all
              </button>
              <button type="button" class="btn sm" data-testid="batch-process-selected" ?disabled=${this.batchBusy} @click=${()=>{this.processBatch((this.batch?.valid??[]).filter(a=>this.batchChecked.has(a)))}}>
                Process selected (${this.batchChecked.size})
              </button>
              <sl-checkbox
                class="push"
                data-testid="batch-select-all"
                ?checked=${(this.batch?.valid??[]).every(a=>this.batchChecked.has(a))}
                ?indeterminate=${this.batchChecked.size>0&&this.batchChecked.size<(this.batch?.valid.length??0)}
                @sl-change=${a=>{const n=a.target.checked;this.batchChecked=n?new Set(this.batch?.valid??[]):new Set}}
              >Select all</sl-checkbox>
            </div>`:o}
        ${this.batchError?r`<div class="field-error" role="alert">${this.batchError}</div>`:o}
        <div class="batch-list" data-testid="batch-list">
          ${this.batch?r`${this.batch.valid.map(a=>{let n=a,l="";try{const c=new URL(a);n=c.hostname,l=`${c.pathname}${c.search}`}catch{}return r`<label class="batch-item check-row" title=${a}>
                  <input
                    type="checkbox"
                    class="check"
                    .checked=${this.batchChecked.has(a)}
                    value=${a}
                    @change=${c=>{const h=new Set(this.batchChecked);c.target.checked?h.add(a):h.delete(a),this.batchChecked=h}}
                  /><span>${n}</span><span class="bpath">${l}</span>
                </label>`})}${this.batch.invalid.map(a=>r`<div class="batch-invalid" title="Not an http(s) link: skipped">Skipped: ${a}</div>`)}${!this.batch.valid.length&&!this.batch.invalid.length?r`<div class="empty">The file had no links.</div>`:o}`:o}
        </div>
      </div>
    </section>`}renderInflight(){const e=this.runs.filter(K);return r`<div class="inflight" aria-live="polite">
      ${e.map((t,s)=>{const i=t.status==="queued"?t.started_ms:t.running_ms??t.started_ms;return r`<button
          type="button"
          class="pending"
          data-testid="mission-inflight"
          data-tutorial=${s===0?"resumes-inflight":o}
          data-run-id=${t.id}
          title="Show this build's log"
          @click=${()=>{Y(L.activityOpen,{runId:t.id})}}
        >
          <span class="spin" aria-hidden="true"></span><span class="pj">${t.job}</span><span class="pt">${t.status==="queued"?`queued #${t.position??1} · ${qe(this.now-i)}`:qe(this.now-i)}</span>
          <span class="ps">${t.status==="queued"?"Waiting for a build slot…":wt(t)}</span>
        </button>`})}
    </div>`}gmailChip(e){const t=Ds(e);return t?r`<span class="gmail-tag" data-testid="gmail-tag" @click=${s=>s.stopPropagation()}>From Gmail<hud-info-tip trigger="hover" label="Why ${e.job} moved" text=${t}></hud-info-tip></span>`:o}renderMission(e,t,s){const i=e.report?.match_pct??0,a=Q(e),n=this.notesDraft.get(e.id),l=yt(i),c=m=>m.stopPropagation(),h=this.applyChip(e),y=this.gmailChip(e);return r`<article class="mcard ${this.active===e.id?"active":""} ${this.denseList?"dense":""}" role="listitem" aria-posinset=${t} aria-setsize=${s} data-app-id=${e.id} @click=${()=>this.openApp(e.id,!1)}>
      <sl-tooltip trigger="hover" data-testid="mission-title-tip" content="${e.job} · built ${Be(e.updated_ms)}" placement="top-start" hoist>
        <button
          type="button"
          class="job"
          data-testid="open-btn"
          data-tutorial="resumes-open"
          aria-label="Open ${e.job}"
          aria-current=${this.active===e.id?"true":o}
          @click=${m=>{c(m),m.currentTarget.closest("sl-tooltip")?.hide?.(),this.openApp(e.id,!1)}}
        >${e.job}</button>
      </sl-tooltip>
      <div class="meta">
        <sl-select
          class="label-sr"
          size="small"
          hoist
          data-testid="status-select"
          label="Status for ${e.job}"
          aria-label="Status for ${e.job}"
          .value=${e.status}
          @click=${c}
          @sl-change=${m=>{const w=m.target.value;w&&w!==e.status&&this.setStatus(e,w)}}
        >
          ${ze.map(m=>r`<sl-option value=${m}>${G(m)}</sl-option>`)}
        </sl-select>
        <span class="ats ${l}" title="ATS match">${J(i)}</span>
      </div>
      <div class="row">
        <input
          class="notes field-input"
          placeholder="Notes…"
          maxlength="2000"
          aria-label="Notes for ${e.job}"
          title=${(n??e.notes??"")||o}
          .value=${n??e.notes??""}
          @click=${c}
          @input=${m=>{const w=new Map(this.notesDraft);w.set(e.id,m.target.value),this.notesDraft=w}}
          @change=${m=>{this.saveNotes(e,m.target.value)}}
        />
          <sl-tooltip trigger="hover" content=${e.last_download_ms?`Download ${a} · downloaded ${e.downloads}×, last ${new Date(e.last_download_ms).toLocaleString()}`:`Download ${a} · never downloaded`} hoist>
            <a
              class="btn sm dl"
              data-testid="download-btn"
              href=${ye(e)}
              download=${a}
              aria-label="Download ${a} (downloaded ${e.downloads} time${e.downloads===1?"":"s"})"
              @click=${m=>{c(m),this.afterDownload()}}
              ><sl-icon name="download" aria-hidden="true"></sl-icon><span data-testid="downloads" aria-hidden="true">${e.downloads}</span></a
            >
          </sl-tooltip>
        ${this.renderApplyMenu(e,"card")}
        ${ne(e.report?.source?.url)?r`<sl-tooltip trigger="hover" content="Open the job listing" hoist
              ><a class="btn sm ghost icon-only" href=${e.report.source?.url??""} target="_blank" rel="noopener noreferrer" data-testid="source-link" aria-label="Open the job listing for ${e.job}" @click=${c}
                ><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon></a
            ></sl-tooltip>`:o}
        <hud-confirm-delete size="sm" icon-only label="Delete" item="${e.job} from the tracker" hint="Delete from the tracker (keeps the PDF on disk)" @click=${c} @hud-confirm=${()=>{this.removeMission(e)}}></hud-confirm-delete>
      </div>
      ${pe(e)||ce(e).from_brief||h!==o||y!==o||this.isStale(e)?r`<div class="tags">
            ${y}
            ${this.isStale(e)?r`<hud-chip tone="info" data-testid="stale-badge">${this.staleWhy(e)==="options"?"Defaults changed":"Profile changed"}</hud-chip>`:o}
            ${h}
            ${pe(e)?r`${Ts("Demo mission from the tutorial: not a real resume","mission-tutorial-chip")}`:o}
            ${ce(e).from_brief?r`<hud-chip data-testid="brief-tag" data-tutorial="resumes-brief-tag" title="Built from your description, not a job description">from brief</hud-chip>`:o}
          </div>`:o}
    </article>`}warnProfile(){return this.loaded&&!this.apps.length&&this.profileEmpty&&!$.active.get()}renderMissions(){let e;const t=this.loaded&&this.apps.length>0,s=this.loadError?r`<hud-error
          variant="banner"
          data-testid="missions-error"
          heading=${t?"Couldn't refresh your missions":"Couldn't load your missions"}
          message=${this.loadError}
          note=${t?"Showing what was loaded before.":""}
          ?no-dismiss=${!t}
          @hud-retry=${()=>{this.refresh()}}
        ></hud-error>`:o,i=this.visible(),a=i.length>0&&t;if(this.loadError&&!t)e=o;else if(!this.loaded)e=r`<div class="empty" aria-busy="true">Loading missions…</div>`;else if(this.warnProfile())e=r`<hud-state data-testid="resumes-empty-profile" heading=${me.profile.heading} message=${me.profile.message}>
        <a slot="action" class="btn primary" href=${me.profile.href}><sl-icon name="person-badge" aria-hidden="true"></sl-icon>${me.profile.cta}</a>
      </hud-state>`;else if(!this.apps.length)e=r`<div class="empty" ?hidden=${this.runs.some(K)}>No missions yet. Paste a job link above and press Enter.
        <div class="actions"><button type="button" class="btn sm" @click=${()=>this.urlInput.focus()}><sl-icon name="link-45deg" aria-hidden="true"></sl-icon>Paste a job link</button></div></div>`;else if(!i.length)e=r`<div class="empty" data-testid="missions-empty">No missions match these filters
        <div class="actions"><button type="button" class="btn sm" data-tutorial="resumes-filter-clear" @click=${()=>this.clearAll()}><sl-icon name="x-circle" aria-hidden="true"></sl-icon>Clear filters</button></div></div>`;else{const l=i.slice(0,this.windowSize),c=i.length-l.length,h=l.slice(0,Math.max(this.painted,de));h.length<l.length&&this.paintMore(),e=r`${He(h,y=>y.id,(y,m)=>this.renderMission(y,m+1,i.length))}${c>0?r`<div class="more-row" role="listitem"><button type="button" class="btn sm" data-testid="missions-more" @click=${()=>this.windowSize+=O}>Show ${Math.min(O,c)} more <span class="n">(${c} left)</span></button></div>`:o}`}const n=!!this.active&&t&&i.length>0&&!i.some(l=>l.id===this.active)&&this.apps.some(l=>l.id===this.active);return r`<section class="panel" aria-labelledby="h-log" data-tour="missions">
        <div class="missions-head">
          <h2 id="h-log" tabindex="-1">Missions ${this.apps.length?r`<sl-badge variant="neutral" pill>${this.apps.length} tracked</sl-badge>`:o}</h2>
          ${this.renderRebuildAll(i)}
        </div>
        ${s} ${this.renderInflight()} ${t?this.renderFilterBar(i):o}
        ${n?r`<p class="mf-hidden" data-testid="missions-hidden-note">Open mission hidden by filters · <button type="button" class="linkish" @click=${()=>this.clearAll()}>Show all</button></p>`:o}
        <div class="mlist-wrap" data-testid="mission-log-wrap">
          <div
            class="missions"
            data-testid="mission-log"
            role=${a?"list":o}
            aria-label=${a?"Missions":o}
            @scroll=${l=>this.onListScroll(l.currentTarget)}
            @keydown=${l=>this.onListKey(l)}
          >
            ${e}
          </div>
        </div>
      </section>
      ${this.renderIntel()}`}renderFilterBar(e){const t=this.filter,s=ui(this.apps,t,Date.now()),i=ke(t),a=Ze(t),n=this.compact,l=z.reduce((g,re)=>g+s[re],0),c=xe.some(g=>g.value===t.days)?xe:[...xe,{value:t.days,label:`Past ${t.days} days`}],h=Ue.find(g=>g.value===t.sort)?.label??"Newest",y=r`<sl-dropdown
      hoist
      placement="bottom-end"
      data-testid="missions-view"
      @sl-select=${g=>{const[re,st]=g.detail.item.value.split(":");re==="sort"?this.setFilter({...this.filter,sort:st}):re==="days"?this.setFilter({...this.filter,days:Number(st)||0}):re==="dense"&&this.setDense(!this.denseList)}}
    >
      <button type="button" class="btn sm ghost mf-view" slot="trigger" data-testid="missions-sort" aria-haspopup="menu" aria-label="Sort and view: ${h}"><sl-icon name="sort-down" aria-hidden="true"></sl-icon>${h}</button>
      <sl-menu>
        <sl-menu-label>Sort</sl-menu-label>
        ${Ue.map(g=>r`<sl-menu-item type="checkbox" value="sort:${g.value}" ?checked=${t.sort===g.value}>${g.label}</sl-menu-item>`)}
        <sl-divider></sl-divider>
        <sl-menu-label>Reached its stage</sl-menu-label>
        ${c.map(g=>r`<sl-menu-item type="checkbox" value="days:${g.value}" ?checked=${t.days===g.value}>${g.label}</sl-menu-item>`)}
        <sl-divider></sl-divider>
        <sl-menu-item type="checkbox" value="dense" data-testid="missions-compact" ?checked=${this.denseList}>Compact list</sl-menu-item>
      </sl-menu>
    </sl-dropdown>`,m=r`<div class="mf-stages" role="group" aria-label="Stage">
      <button type="button" class="mf-pill" data-testid="missions-stage" data-stage="all" aria-pressed=${a?"true":"false"} @click=${()=>this.setFilter(et(t))}>All <span class="n">${l}</span></button>
      ${z.map(g=>r`<button
          type="button"
          class="mf-pill"
          data-testid="missions-stage"
          data-stage=${g}
          data-tutorial=${g==="applied"?"resumes-filter-stage":o}
          aria-pressed=${!a&&t.stages.includes(g)?"true":"false"}
          @click=${()=>this.setFilter(ri(t,g))}
        >${G(g)} <span class="n">${s[g]}</span></button>`)}
      <button type="button" class="mf-pill arch" data-testid="missions-archived" aria-pressed=${se(t)?"true":"false"} @click=${()=>this.setFilter(tt(t))}>Show archived (${s.archived})</button>
    </div>`,w=r`<div
      class="mf-panel"
      id="mf-panel"
      ?hidden=${n&&!this.filtersOpen}
      @keydown=${g=>{n&&g.key==="Escape"&&this.filtersOpen&&(g.stopPropagation(),this.filtersOpen=!1,this.updateComplete.then(()=>this.renderRoot.querySelector('[data-testid="missions-filters-toggle"]')?.focus()))}}
    >
      ${m}
    </div>`;return r`<div class="mfilter" data-testid="missions-filter" role="search" aria-label="Filter missions">
      <div class="mf-top">
        <input
          type="search"
          class="field-input mf-search"
          data-testid="missions-search"
          data-tutorial="resumes-filter-search"
          placeholder="Company or role"
          aria-label="Search missions"
          maxlength=${Ge}
          .value=${this.qDraft}
          @input=${g=>this.onSearch(g.target.value)}
        />
        ${n?r`<button
              type="button"
              class="btn sm"
              data-testid="missions-filters-toggle"
              data-tutorial="resumes-filters-toggle"
              aria-expanded=${this.filtersOpen?"true":"false"}
              aria-controls="mf-panel"
              @click=${()=>this.filtersOpen=!this.filtersOpen}
            ><sl-icon name="funnel" aria-hidden="true"></sl-icon>Filters${i.length?` (${i.length})`:""}</button>`:o}
      </div>
      ${w}
      ${i.length?r`<div class="mf-chips">
            ${i.map(g=>r`<button type="button" class="mf-chip" data-testid="missions-chip" data-key=${g.key} title=${g.label} aria-label="Remove filter: ${g.label}" @click=${()=>this.removeChip(g.key)}><span>${g.label}</span><sl-icon name="x-lg" aria-hidden="true"></sl-icon></button>`)}
            <button type="button" class="btn sm ghost" data-testid="missions-clear" data-tutorial=${e.length?"resumes-filter-clear":o} @click=${()=>this.clearAll()}>Clear filters</button>
          </div>`:o}
      <div class="mf-foot">
        <p class="mf-status" data-testid="missions-status" role="status" aria-live="polite">${kt(e.length,this.apps.length)}</p>
        ${y}
      </div>
    </div>`}removeChip(e){e==="q"&&this.qTimer&&(clearTimeout(this.qTimer),this.qTimer=null),this.setFilter(mi(this.filter,e)),this.keepFocus()}renderRebuildAll(e){const t=this.allState;if(t?.running)return r`<div class="rebuild-all" data-testid="rebuild-all-progress" role="status" aria-live="polite">
        <span class="spin" aria-hidden="true"></span><span>${vt(t)}</span>
        <button type="button" class="btn sm ghost" data-testid="rebuild-all-cancel" aria-disabled=${t.cancelling?"true":"false"} @click=${()=>this.rebuildAll.cancel()}>Cancel</button>
      </div>`;const s=this.staleIds(),i=s.length;if(!i)return o;const a=new Set(e.map(l=>l.id)),n=s.filter(l=>!a.has(l)).length;return r`<sl-tooltip trigger="hover" content=${xi(i,n)}
      ><button type="button" class="btn sm rebuild-stale" data-testid="rebuild-all-stale" @click=${()=>{this.startRebuildAll()}}>
        <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>${$i(i,n)}
      </button></sl-tooltip
    >`}renderIntel(){const e=this.stats,t=e?Qs(e):[],s=this.loaded&&!(this.loadError&&!this.apps.length),i=Xs(e?.by_status,s);let a;return i.mode==="pending"?a=ze.map(n=>r`<div class="frow"><span>${G(n)}</span><span></span><span class="num" title="Not loaded yet">—</span></div>`):i.mode==="text"?a=r`<p class="funnel-text">${i.text}</p>`:a=ze.map(n=>{const l=e?.by_status[n]??0,c=this.filter.stages.length===1&&this.filter.stages[0]===n;return r`<button
          type="button"
          class="frow fbtn"
          data-testid="funnel-row"
          data-stage=${n}
          aria-pressed=${c?"true":"false"}
          aria-label="${G(n)}, ${l}"
          title="Show only ${G(n)}"
          @click=${()=>{this.setView("missions"),this.setFilter(ni(this.filter,n)),this.updateComplete.then(()=>this.renderRoot.querySelector('[data-testid="missions-filter"]')?.scrollIntoView?.({block:"nearest"}))}}
        ><span>${G(n)}</span><span class="fbar" aria-hidden="true"><i ${Re(100*l/i.max)}></i></span><span class="num">${l}</span></button>`}),$.active.get()?r`<section class="panel" aria-labelledby="h-intel">
        <h2 id="h-intel">Intel</h2>
        <p class="none" data-testid="intel-sandbox">Hidden during the tutorial: Intel counts only your own missions, never the demo ones.</p>
      </section>`:r`<section class="panel" aria-labelledby="h-intel">
      <h2 id="h-intel">Intel</h2>
      <div class="funnel" data-testid="intel-funnel" role="group" aria-label="Missions by status" aria-busy=${i.mode==="pending"&&!this.loadError?"true":"false"}>${a}</div>
      <div class="sub">Most requested skills you lack</div>
      <div class="intel" data-testid="intel-gaps">
        ${t.length?t.map(n=>r`<div class="frow intel-item ${n.common?"common":""}">
                <span>${n.term}</span>${n.bar===null?r`<span></span>`:r`<span class="fbar" aria-hidden="true"><i ${Re(n.bar)}></i></span>`}<span class="num">${n.label}</span>
              </div>`):r`<div class="none">No gaps recorded yet.</div>`}
      </div>
    </section>`}renderInsights(){const e=this.current(),t=e?.report,s=e?ce(e):void 0,i=Math.max(0,Math.min(100,t?.match_pct??0)),a=s?.confidence??[],n=s?.rounds??[];return r`<section class="panel" aria-labelledby="h-score" data-tour="score" data-tutorial-result>
        <h2 id="h-score">ATS score ${e?r`<hud-chip class="head-chip" wrap data-testid="score-job">${e.job}</hud-chip>`:r`<hud-chip class="head-chip">no mission</hud-chip>`}</h2>
        <div class="gauge">
          <div data-tutorial="resumes-ats"><div class="v ${t?yt(i):""}" data-testid="gauge-match">${t?J(t.match_pct):"--"}</div><div class="k hint">ATS match</div></div>
          <dl class="readouts">
            <dt>Claimable</dt><dd data-testid="gauge-claim">${t?J(t.claim_pct):"--"}</dd>
            <dt>PDF verified</dt><dd data-testid="gauge-verified">${t?t.pdf_check?.status==="not_verified"?"Not verified":J(t.verified_pct):"--"}</dd>
            <dt>Keywords</dt><dd>${t?`${t.matched.length} / ${t.total_terms}`:"--"}</dd>
            <dt>Pages</dt><dd>${t?.pages||"--"}</dd>
            <dt>Headline</dt><dd class="clamp" data-testid="gauge-headline">${t?.headline?r`<sl-tooltip trigger="hover focus" content=${t.headline}><span tabindex="0">${t.headline}</span></sl-tooltip>`:"--"}</dd>
          </dl>
        </div>
        ${Pt(t)?r`<p class="hint headline-origin" data-testid="headline-origin">Headline: ${Pt(t)}</p>`:o}
        ${this.renderSummaryOrigin(t)}
        ${t?i>=95?r`<div class="target ok"><sl-icon name="check-circle" aria-hidden="true"></sl-icon>Target met: ≥95% ATS match</div>`:r`<div class="target low"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${(95-i).toFixed(1)} pts below the 95% target${t.gaps.length?` · ${t.gaps.length} gap${t.gaps.length>1?"s":""}`:""}</div>`:o}
        <div class="sub">Matched</div>
        <div class="chips" data-testid="matched-chips">${t?Ie([["ok",t.matched]],"None"):r`<span class="none">--</span>`}</div>
        <div class="sub">Gaps &amp; cut for space</div>
        <div class="chips" data-testid="gap-chips" data-tutorial="resumes-gaps">${t?Ie([["warn",t.cut],["bad",t.gaps]],"No gaps: everything the JD asks for is on your resume."):r`<span class="none">--</span>`}</div>
      </section>
      <section class="panel" aria-labelledby="h-conf">
        <h2 id="h-conf">Skill confidence <sl-badge variant="neutral" pill data-testid="confidence-score">${a.length?`${Math.round((t?.confidence_score??0)*100)}%`:"--"}</sl-badge></h2>
        <div class="hint" data-testid="source-info">
          ${t?.source?r`Source: ${ne(t.source.url)?r`<a href=${t.source.url} target="_blank" rel="noopener noreferrer">${t.source.title||t.source.url}</a>`:t.source.title||t.source.url} · via ${t.source.strategy} · extraction quality ${Number(t.source.quality).toFixed(2)}`:e?"Source: pasted JD":o}
          ${e?r`<hud-jd-view app-id=${e.id}></hud-jd-view>`:o}
        </div>
        <div class="sub">Evidence per JD skill</div>
        <div data-testid="confidence-list">
          ${a.length?a.map(l=>{const c=r`<div class="conf">
                    <span>${l.surface}</span><span class="fbar" aria-hidden="true"><i ${Re(Math.round(l.confidence*100))}></i></span><span class="lvl">${l.level}</span>
                  </div>`;return l.evidence?r`<sl-tooltip trigger="hover" content=${l.evidence}>${c}</sl-tooltip>`:c}):r`<span class="none">${e?"Not evaluated for this build (rebuild to score evidence).":"Built resumes show how strongly each skill is evidenced."}</span>`}
        </div>
        <div class="sub">Build rounds</div>
        <div data-testid="rounds">
          ${n.length?n.map(l=>r`<div class="round"><span class=${l.best?"best":""}>R${l.round}${l.best?" · best":""}</span><span title=${l.label}>${l.label}</span><span class="num ${l.best?"best":""}">${l.best?`${l.score.toFixed(1)} best`:l.score.toFixed(1)}</span></div>`):r`<span class="none">--</span>`}
        </div>
      </section>`}renderDoc(e){const t=Za(e);if(!t.length)return r`<div class="empty">This resume was built before click-to-edit existed.
        <div class="actions"><button type="button" class="btn sm" data-testid="doc-rebuild" @click=${()=>{this.rebuild(e)}}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Rebuild to enable editing</button></div></div>`;const s=ce(e).stale_overrides??[];let i;const a=[],n=t.find(l=>l.id.startsWith("exp/"))?.id;s.length&&a.push(r`<div class="stale" data-testid="stale-overrides" role="status">${Js(s)}</div>`);for(const l of t){l.section!==i&&(i=l.section,a.push(r`<div class="doc-sec">${i}</div>`));const c=this.rebuilding?.app===e.id&&this.rebuilding.id===l.id,h=!!this.editing&&this.editing.app===e.id&&this.editing.id===l.id;a.push(r`<button type="button" class="doc-line ${l.overridden?"overridden":""} ${c?"rebuilding":""}" data-line-id=${l.id} data-tutorial=${l.id===n?"resumes-line":o} title="Click to edit" ?hidden=${h} aria-expanded=${h?"true":"false"} @click=${()=>{this.openLine(l)}}>
        ${l.text}${l.overridden?r`<span class="tagx">this resume</span>`:o}
      </button>`),h&&a.push(this.renderLineEditor(e,l))}return a}renderLineEditor(e,t){const s=t.id.startsWith("exp/"),i=this.editing?.text??"";return r`<div class="line-editor">
      <label class="field-label" for="line-text">${Zs(t)}</label>
      <textarea
        id="line-text"
        class="field-input"
        data-size="sm"
        data-testid="line-text"
        data-tutorial="resumes-line-text"
        .value=${i}
        @input=${a=>{this.editing&&(this.editing={...this.editing,text:a.target.value})}}
        @keydown=${a=>{a.key==="Escape"&&(a.stopPropagation(),this.closeLine(t.id))}}
      ></textarea>
      ${this.editError?r`<div class="field-error" role="alert">${this.editError}</div>`:o}
      <div class="actions-row">
        <button type="button" class="btn sm primary" data-testid="line-save-resume" data-tutorial="resumes-line-save" ?disabled=${this.editBusy} aria-busy=${this.editBusy?"true":"false"} @click=${()=>{this.sendEdit(e,t,{text:this.editing?.text??"",scope:"resume"},"Saved for this resume · rebuilding")}}>Save: this resume</button>
        <button type="button" class="btn sm" data-testid="line-save-everywhere" ?disabled=${this.editBusy} @click=${()=>{this.sendEdit(e,t,{text:this.editing?.text??"",scope:"everywhere"},"Saved to your profile · rebuilding")}}>Save: everywhere</button>
        ${s?r`<button type="button" class="btn sm" data-testid="line-hide" ?disabled=${this.editBusy} @click=${()=>{this.sendEdit(e,t,{hide:!0,scope:"resume"},"Hidden on this resume · rebuilding")}}>Hide on this resume</button>`:o}
        ${t.overridden?r`<button type="button" class="btn sm ghost" data-testid="line-reset" data-tutorial="resumes-line-reset" ?disabled=${this.editBusy} @click=${()=>{this.sendEdit(e,t,{reset:!0,scope:"resume"},"Reset to your profile · rebuilding")}}>Reset</button>`:o}
        <button type="button" class="btn sm ghost push" @click=${()=>this.closeLine(t.id)}>Cancel</button>
      </div>
    </div>`}renderPreview(){const e=this.current(),t=this.runs.find(i=>i.id===this.follow&&K(i)),s=t?r`<div class="building" data-testid="preview-building" role="status" aria-live="polite">
          <span class="spin" aria-hidden="true"></span>
          <div class="big">Building ${t.job}… ${qe(this.now-(t.running_ms??t.started_ms))}</div>
          <div class="step">${t.status==="queued"?`Queued #${t.position??1}: waiting for a build slot`:wt(t)}</div>
        </div>`:r`<div class="building" data-testid="preview-building" hidden></div>`;return r`<section class="panel preview-panel" aria-labelledby="detail-title" data-tour="preview">
      ${s}
      <div class="detail-head">
        ${e?this.renderTitle(e):r`<span class="title" id="detail-title" data-testid="detail-title">No mission open</span>`}
        ${e?r`${this.renderField(e,"company")}${this.renderField(e,"role")}`:o}
        ${e?r`<span class="src">${ne(e.report?.source?.url)?r`<a href=${e.report.source?.url??""} target="_blank" rel="noopener noreferrer">Job listing<span class="sr"> (opens in a new tab)</span></a>`:"Pasted job description"} · built ${Be(e.updated_ms)} ·
                <span data-testid="options-label">${this.buildState?.items[e.id]?.label??"Uses your defaults"}</span></span>
              <div class="detail-actions">
                ${this.renderGenerateMenu(e)} ${this.renderApplyMenu(e,"header")}
                ${this.crowded?o:this.renderRebuildControls(e)}
                ${this.crowded?r`<span class="more-wrap" data-tutorial="resumes-rebuild">${this.renderMoreMenu(e)}</span>`:r`<sl-tooltip content="Full screen (F)"
                        ><button type="button" class="btn sm icon-only" data-testid="fullscreen-btn" data-tutorial="resumes-fullscreen" aria-label="Full screen" aria-keyshortcuts="F" @click=${()=>this.openViewer()}><sl-icon name="arrows-fullscreen" aria-hidden="true"></sl-icon></button
                      ></sl-tooltip>
                      <sl-tooltip content="Open the PDF in a new tab"
                        ><a class="btn sm icon-only" data-testid="open-new-tab" href=${Se(e)} target="_blank" rel="noopener" aria-label="Open the PDF in a new tab"><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon></a
                      ></sl-tooltip>`}
                ${this.tight?o:r`<a class="btn sm" data-testid="preview-download" href=${ye(e)} download=${Q(e)} @click=${()=>this.afterDownload()}><sl-icon name="download" aria-hidden="true"></sl-icon>Download</a>`}
              </div>`:o}
      </div>
      ${e?r`<div class="doc-tabs">
            <sl-radio-group
              size="small"
              class="label-sr"
              label="Resume view"
              name="doc-view"
              data-testid="doc-tabs"
              .value=${this.docTab}
              @sl-change=${i=>{this.showTab(i.target.value==="edit"?"edit":"pdf")}}
            >
              <sl-radio-button value="pdf" data-testid="doc-tab-pdf" data-tutorial="resumes-tab-pdf"><sl-icon slot="prefix" name="file-earmark-pdf" aria-hidden="true"></sl-icon>PDF</sl-radio-button>
              <sl-radio-button value="edit" data-testid="doc-tab-edit" data-tutorial="resumes-tab-edit"><sl-icon slot="prefix" name="pencil" aria-hidden="true"></sl-icon>Edit text</sl-radio-button>
            </sl-radio-group>
            <span class="hint">Click any line to change it for this resume or everywhere; the PDF rebuilds automatically.</span>
          </div>`:o}
      ${e?this.renderStaleNotice(e):o} ${e?this.renderPdfCheck(e):o} ${e?this.renderBuildWarnings(e):o} ${e?this.renderFitSummary(e):o}
      <div class="doc-pane" data-testid="doc-lines" ?hidden=${!e||this.docTab!=="edit"}>${e&&this.docTab==="edit"?this.renderDoc(e):o}</div>
      <div class="preview-empty" data-testid="preview-empty" ?hidden=${!!e||!!t}>
        <sl-icon class="icon-lg" name="file-earmark-text" aria-hidden="true"></sl-icon>
        <div>Paste a job link above, or open a mission on the left.</div>
        <button type="button" class="btn sm" data-testid="preview-empty-cta" @click=${()=>this.urlInput.focus()}><sl-icon name="link-45deg" aria-hidden="true"></sl-icon>Paste a job link</button>
      </div>
      ${e?Os(this.tight,r`<iframe class="preview" data-testid="pdf-preview" title="Resume PDF preview" src=${zt(e,!this.tight)} ?hidden=${this.docTab!=="pdf"}></iframe>`):o}
    </section>`}renderTitle(e){const t=this.renameOf(e);if(t.phase==="idle")return r`<span class="title-row">
        <sl-tooltip trigger="hover" content=${Q(e)}
          ><span class="title" id="detail-title" data-testid="detail-title" @click=${()=>this.startRename(e)}>${e.job}</span></sl-tooltip
        ><sl-tooltip trigger="hover" content="Rename"
          ><button type="button" class="btn sm ghost icon-only rename-btn" data-testid="rename-btn" aria-label="Rename mission" @click=${()=>this.startRename(e)}>
            <sl-icon name="pencil" aria-hidden="true"></sl-icon></button
        ></sl-tooltip>
      </span>`;const s=t.phase==="saving",i=t.phase==="editing"?t.error:null;return r`<form
      class="rename"
      data-testid="rename-form"
      aria-busy=${s?"true":"false"}
      @submit=${a=>{a.preventDefault(),this.submitRename(e)}}
    >
      <span class="sr" id="detail-title">${e.job}</span>
      <input
        class="field-input rename-input"
        data-testid="rename-input"
        aria-label="Mission name"
        aria-invalid=${i?"true":"false"}
        aria-describedby=${i?"rename-error":o}
        autocomplete="off"
        spellcheck="false"
        ?readonly=${s}
        .value=${t.text}
        @input=${a=>this.renameEvent(e,{type:"input",text:a.target.value})}
        @keydown=${a=>{a.key==="Escape"?(a.preventDefault(),a.stopPropagation(),this.cancelRename(e)):a.key==="Enter"&&!a.isComposing&&(a.preventDefault(),this.submitRename(e))}}
        @blur=${()=>{const a=this.renameOf(e);a.phase==="editing"&&!a.error&&this.submitRename(e,!1)}}
      />
      <button type="submit" class="btn sm" data-testid="rename-save" aria-disabled=${s?"true":"false"}>
        ${s?r`<span class="spin" aria-hidden="true"></span>Saving…`:"Save"}
      </button>
      <hud-info-tip label="About renaming" text="Only the name changes. The resume, its files and its history stay; downloads use the new name. Esc cancels."></hud-info-tip>
      ${i?r`<p class="rename-error" id="rename-error" role="alert" data-testid="rename-error">
            ${i}
            ${t.phase==="editing"&&t.failed?r`<button type="button" class="btn sm" data-testid="rename-retry" @click=${()=>{this.submitRename(e)}}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>`:o}
          </p>`:o}
    </form>`}renderSummaryOrigin(e){const t=Ba(e);if(!t)return o;const s=e?.summary_origin==="role_swap"?" Your summary was kept, with its opening matched to the job title.":"",i=t.refused?.replace(/\.+$/,"")??"",a=i?`${i.charAt(0).toUpperCase()}${i.slice(1)}.${s}`:"";return r`<p class="hint summary-origin" data-testid="summary-origin">
      ${t.text}${t.ai?r`<span class="field-mark" data-testid="summary-ai" aria-hidden="true" title="Polished by Claude from your summary">AI</span>`:o}${t.refused?r` · <span class="refused"
              ><span data-testid="summary-refused">Claude's polish refused</span
              ><hud-info-tip label="Why Claude's polish was refused" text=${a}></hud-info-tip
            ></span>`:o}
    </p>`}renderField(e,t){const s=this.fieldEdit?.id===e.id&&this.fieldEdit.field===t?this.fieldEdit:null,i=Nt[t];if(!s){const a=i.label(e),n=this.fieldSaved?.id===e.id&&this.fieldSaved.field===t;return r`<span class="${t}-wrap"
        ><button
          type="button"
          class="btn sm ghost ${t}-btn ${a.empty?"empty":""}"
          data-testid="${t}-btn"
          aria-label=${a.empty?a.text:`${i.name}: ${a.text}. Edit`}
          @click=${()=>this.startField(e,t)}
        >
          <sl-icon name=${i.icon} aria-hidden="true"></sl-icon>${a.text}</button
        >${a.mark?r`<span class="field-mark" data-testid="${t}-${a.mark.id}" title=${a.mark.title}>${a.mark.text}</span>`:o}${n?r`<span class="field-saved" data-testid="${t}-saved"><sl-icon name="check2" aria-hidden="true"></sl-icon>Saved</span>`:o}</span
      >`}return r`<form
      class="head-field ${t}"
      data-testid="${t}-form"
      aria-busy=${s.saving?"true":"false"}
      @submit=${a=>{a.preventDefault(),this.saveField(e,t)}}
    >
      <input
        class="field-input ${t}-input"
        data-testid="${t}-input"
        aria-label=${i.name}
        aria-invalid=${s.error?"true":"false"}
        aria-describedby=${s.error?`${t}-error`:o}
        autocomplete="off"
        spellcheck="false"
        ?readonly=${s.saving}
        .value=${s.text}
        @input=${a=>this.fieldEdit={...s,text:a.target.value,error:null}}
        @keydown=${a=>{a.key==="Escape"?(a.preventDefault(),a.stopPropagation(),this.fieldEdit=null,this.focusField(t)):a.key==="Enter"&&!a.isComposing&&(a.preventDefault(),this.saveField(e,t))}}
      />
      <button type="submit" class="btn sm" data-testid="${t}-save" aria-disabled=${s.saving?"true":"false"}>
        ${s.saving?r`<span class="spin" aria-hidden="true"></span>Saving…`:"Save"}
      </button>
      <hud-info-tip label="About the ${t}" text=${i.tip}></hud-info-tip>
      ${s.error?r`<p class="field-error ${t}-error" id="${t}-error" role="alert" data-testid="${t}-error">${s.error}</p>`:o}
    </form>`}focusField(e){this.updateComplete.then(()=>{(this.renderRoot.querySelector(`[data-testid="${e}-input"]`)??this.renderRoot.querySelector(`[data-testid="${e}-btn"]`))?.focus()})}startField(e,t){this.fieldSaved=null,this.fieldEdit={id:e.id,field:t,text:e[t]??"",error:null,saving:!1},this.focusField(t)}async saveField(e,t){const s=this.fieldEdit;if(!s||s.id!==e.id||s.field!==t||s.saving)return;const i=Nt[t],a=i.check(s.text,e[t]);if(a.ok===!1)return this.fieldEdit={...s,error:a.error},this.focusField(t);if(a.ok==="same")return this.fieldEdit=null,this.focusField(t);this.fieldEdit={...s,saving:!0};try{await b.applications.update(e.id,{[t]:a.value??""}),await this.refresh(),this.fieldEdit?.id===e.id&&this.fieldEdit.field===t&&(this.fieldEdit=null),this.fieldSaved={id:e.id,field:t},clearTimeout(this.fieldSavedTimer),this.fieldSavedTimer=setTimeout(()=>this.fieldSaved=null,4e3),f(a.value?`${i.name} set to ${a.value}`:`${i.name} cleared`),this.focusField(t)}catch(n){this.fieldEdit?.id===e.id&&this.fieldEdit.field===t&&(this.fieldEdit={...s,saving:!1,error:n instanceof Error?n.message:String(n)}),this.focusField(t)}}renderRebuildControls(e){const t=this.isBuilding(e),s=this.previewW===0||this.previewW>=600;return s?r`<sl-tooltip trigger="hover focus" content=${t?"This resume is building":"Build this resume again from your current profile"}
        ><button
          type="button"
          class="btn sm${s?"":" icon-only"}"
          data-testid="preview-rebuild"
          data-tutorial="resumes-rebuild"
          aria-label=${s?o:`Rebuild ${e.job}`}
          aria-disabled=${t?"true":"false"}
          aria-busy=${t?"true":"false"}
          @click=${()=>{this.rebuild(e)}}
        >${t?r`<span class="spin" aria-hidden="true"></span>`:r`<sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>`}${s?t?"Rebuilding…":"Rebuild":o}</button
      ></sl-tooltip>
      <sl-tooltip trigger="hover" content="Build options for this resume"
        ><button type="button" class="btn sm icon-only" data-testid="build-options-btn" aria-label="Build options for ${e.job}" aria-haspopup="dialog" @click=${()=>{this.openOptions(e)}}
          ><sl-icon name="sliders" aria-hidden="true"></sl-icon></button
      ></sl-tooltip>`:r`<sl-dropdown
        hoist
        placement="bottom-end"
        @sl-select=${i=>{i.detail.item.value==="rebuild"?this.rebuild(e):this.openOptions(e)}}
      >
        <button slot="trigger" type="button" class="btn sm icon-only" data-testid="preview-rebuild-menu" data-tutorial="resumes-rebuild" aria-label="Rebuild and build options for ${e.job}" aria-busy=${t?"true":"false"}>
          ${t?r`<span class="spin" aria-hidden="true"></span>`:r`<sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>`}
        </button>
        <sl-menu aria-label="Rebuild">
          <sl-menu-item value="rebuild" data-testid="more-rebuild" aria-disabled=${t?"true":"false"} data-aria-disabled=${t?"true":"false"}><sl-icon slot="prefix" name="arrow-clockwise" aria-hidden="true"></sl-icon>${t?"Rebuilding…":"Rebuild"}</sl-menu-item>
          <sl-menu-item value="options" data-testid="more-options"><sl-icon slot="prefix" name="sliders" aria-hidden="true"></sl-icon>Build options</sl-menu-item>
        </sl-menu>
      </sl-dropdown>`}renderStaleNotice(e){if(!this.isStale(e))return o;const t=this.isBuilding(e),s=this.staleWhy(e)==="options"?"Your resume defaults changed since this resume was built.":"Your profile changed since this resume was built.";return r`<div class="stale-notice" data-testid="stale-notice">
      <sl-icon name="info-circle" aria-hidden="true"></sl-icon>
      <p>${s} Rebuild it to use them now; your edits on this resume are kept.</p>
      <button type="button" class="btn sm" data-testid="stale-rebuild" ?disabled=${t} aria-busy=${t?"true":"false"} @click=${()=>{this.rebuild(e)}}>
        <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>${t?"Rebuilding…":"Rebuild"}
      </button>
    </div>`}renderFitSummary(e){const t=qs(e.report);return t?r`<details class="fit-summary ${t.over?"over":""}" data-testid="fit-summary">
      <summary>${t.text}</summary>
      ${t.items.length?r`<ul>${t.items.map(s=>r`<li>${s}</li>`)}</ul>`:o}
      <p class="hint">Nothing was shortened or reworded. To keep everything, choose Fit content in Build options.</p>
    </details>`:o}renderOptionsDialog(){const e=this.apps.find(l=>l.id===this.optsFor),t=this.optsProfile,s=this.optsDraft,i=t?.sections,a=!Fs(s,this.optsSaved),n=s.headline&&t?t.headlines.indexOf(s.headline):-1;return r`<sl-dialog
      class="opts-dialog"
      data-testid="build-options"
      label=${e?`Build options: ${e.job}`:"Build options"}
      ?open=${!!e}
      @sl-request-close=${l=>{l.target===l.currentTarget&&this.optsSaving&&l.preventDefault()}}
      @sl-after-hide=${l=>{l.target===l.currentTarget&&this.optsFor&&this.closeOptions()}}
    >
      ${this.optsLoading?r`<p class="hint" role="status"><span class="spin" aria-hidden="true"></span>Loading this resume's options…</p>`:!t||this.optsLoadFailed?r`<hud-error variant="block" data-testid="build-options-error" heading="Couldn't load the build options" message=${this.optsError||"Try again."} @hud-retry=${()=>e&&void this.openOptions(e)}></hud-error>`:r`<p class="hint">Only this resume. ${ht(this.optsSaved)}. Saving rebuilds it; your line edits are kept.</p>
              <sl-radio-group
                size="small"
                label="Page limit"
                name="opts-pages"
                data-testid="opts-pages"
                .value=${String(s.pages??"auto")}
                @sl-change=${l=>{const c=l.target.value,h={...this.optsDraft};c==="auto"?delete h.pages:h.pages=c==="fit"?"fit":Number(c),this.optsDraft=h}}
              >
                <sl-radio-button value="auto">My defaults</sl-radio-button>
                <sl-radio-button value="1">1 page</sl-radio-button>
                <sl-radio-button value="2">2 pages</sl-radio-button>
                <sl-radio-button value="fit">Fit content</sl-radio-button>
              </sl-radio-group>
              <sl-select
                size="small"
                hoist
                label="Headline"
                data-testid="opts-headline"
                .value=${n>=0?`h${n}`:"auto"}
                @sl-change=${l=>{const c=l.target.value,h={...this.optsDraft};c==="auto"?delete h.headline:h.headline=t.headlines[Number(c.slice(1))],this.optsDraft=h}}
              >
                <sl-option value="auto">My defaults</sl-option>
                ${t.headlines.map((l,c)=>r`<sl-option value="h${c}" title=${l}>${l.length>70?`${l.slice(0,69)}…`:l}</sl-option>`)}
              </sl-select>
              <fieldset class="opts-sections">
                <legend class="field-label">Sections</legend>
                ${ut.filter(l=>i?.[l]).map(l=>{const c=s.sections?.[l]!==!1,h=c&&!ft(s.sections,l,i);return r`<sl-switch size="small" data-testid="opts-section-${l}" .checked=${c} ?disabled=${h} @sl-change=${y=>this.optsDraft={...this.optsDraft,sections:bt(this.optsDraft.sections,l,y.currentTarget.checked)}}
                    >${mt[l]}${h?r`<span slot="help-text">The last content section stays on.</span>`:o}</sl-switch
                  >`})}
              </fieldset>
              ${this.optsError?r`<p class="field-error" role="alert" data-testid="build-options-save-error"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.optsError}</p>`:o}`}
      <div slot="footer" class="opts-foot">
        <button type="button" class="btn sm ghost" data-testid="opts-defaults" ?disabled=${this.optsSaving||!t||this.optsLoadFailed||!Object.keys(pt(this.optsSaved)).length} @click=${()=>{this.saveOptions(!0)}}>Use my defaults and rebuild</button>
        <button type="button" class="btn sm ghost" data-testid="opts-cancel" ?disabled=${this.optsSaving} @click=${()=>this.closeOptions()}>Cancel</button>
        <button type="button" class="btn sm primary" data-testid="opts-save" ?disabled=${this.optsSaving||!t||this.optsLoadFailed||!a} aria-busy=${this.optsSaving?"true":"false"} @click=${()=>{this.saveOptions()}}>
          ${this.optsSaving?r`<span class="spin" aria-hidden="true"></span>Saving…`:"Save and rebuild"}
        </button>
      </div>
    </sl-dialog>`}renderPdfCheck(e){const t=e.report?.pdf_check;if(!t||t.status==="passed")return o;const s=t.missing??[],i=s.length?s:t.out_of_order??[],a=i.length,n=t.status==="not_verified"?"Not verified":s.length?`${a} ${a===1?"thing is":"things are"} missing or garbled in this PDF`:`${a} ${a===1?"thing reads":"things read"} out of order in this PDF`;return r`<div class="build-warnings" data-testid="pdf-check" role="status">
      <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
      <div>
        <p><strong>${n}</strong></p>
        ${t.status==="not_verified"?r`<p>The finished PDF couldn't be read back to check it${t.reason?` (${t.reason.replace(/\.$/,"")})`:""}. Look it over before you send it.</p>`:r`<ul>${i.map(l=>r`<li>${l}</li>`)}</ul>
              <p>${s.length?"Unusual characters are the most likely cause. Fix the text, then rebuild.":"A job site may read these lines in the wrong place. Look it over before you send it."}</p>`}
      </div>
    </div>`}renderBuildWarnings(e){const t=(ce(e).warnings??[]).filter(s=>s.trim());return t.length?r`<div class="build-warnings" data-testid="build-warnings" role="status">
      <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
      <div>${t.map(s=>{const[i,a]=s.split(It,2);return r`<p>${a===void 0?s:r`${i}<a href="#settings-profile">${It}</a>${a}`}</p>`})}</div>
    </div>`:o}async showTab(e){this.docTab=e,await this.updateComplete,e==="pdf"&&v("resumes:preview-opened")}renderGenerateMenu(e){return r`<sl-dropdown
      data-testid="generate-menu"
      hoist
      @sl-select=${t=>this.openGenerator(e,t.detail.item.value)}
    >
      <button slot="trigger" type="button" class="btn sm" data-testid="generate-btn" data-tutorial="resumes-generate" aria-label="Generate a document for ${e.job}" title="Cover letter, application answers or interview prep">
        <sl-icon name="stars" aria-hidden="true"></sl-icon>Generate<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
      </button>
      <sl-menu aria-label="Generate">
        ${Je.map(t=>r`<sl-menu-item value=${t.kind} data-testid="gen-${t.kind}" data-tutorial=${t.kind==="cover_letter"?"resumes-gen-cover-letter":o}>${t.label}</sl-menu-item>`)}
      </sl-menu>
    </sl-dropdown>`}renderMoreMenu(e){return r`<sl-dropdown
      hoist
      placement="bottom-end"
      @sl-select=${t=>{const s=this.renderRoot.querySelector('[data-testid="preview-more"]'),i=t.detail.item.value;i==="rebuild"?this.rebuild(e):i==="options"?this.openOptions(e):i==="full"?this.openViewer(s):i==="download"?this.download(e):window.open(Se(e),"_blank","noopener")}}
    >
      <button slot="trigger" type="button" class="btn sm" data-testid="preview-more" data-tutorial="resumes-fullscreen" aria-label=${this.tight?"More: rebuild, build options, download, full screen, new tab":"More: rebuild, build options, full screen, new tab"}>
        <sl-icon name="three-dots" aria-hidden="true"></sl-icon>More<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
      </button>
      <sl-menu aria-label="More">
        <sl-menu-item value="rebuild" data-testid="more-rebuild" aria-disabled=${this.isBuilding(e)?"true":"false"} data-aria-disabled=${this.isBuilding(e)?"true":"false"}><sl-icon slot="prefix" name="arrow-clockwise" aria-hidden="true"></sl-icon>${this.isBuilding(e)?"Rebuilding…":"Rebuild"}</sl-menu-item>
        <sl-menu-item value="options" data-testid="more-options"><sl-icon slot="prefix" name="sliders" aria-hidden="true"></sl-icon>Build options</sl-menu-item>
        ${this.tight?r`<sl-menu-item value="download" data-testid="preview-download"><sl-icon slot="prefix" name="download" aria-hidden="true"></sl-icon>Download</sl-menu-item>`:o}
        <sl-menu-item value="full" data-testid="fullscreen-btn"><sl-icon slot="prefix" name="arrows-fullscreen" aria-hidden="true"></sl-icon>Full screen<kbd slot="suffix">F</kbd></sl-menu-item>
        <sl-menu-item value="tab" data-testid="open-new-tab"><sl-icon slot="prefix" name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open the PDF in a new tab</sl-menu-item>
      </sl-menu>
    </sl-dropdown>`}download(e){const t=document.createElement("a");t.href=ye(e),t.download=Q(e),this.renderRoot.appendChild(t),t.click(),t.remove(),this.afterDownload()}renderApplyMenu(e,t){const s=this.applyDoc?.missions.find(h=>h.app_id===e.id),i=Et(e,s,this.applyDoc,this.applyLive.value,this.applyDocFailed),a=ne(e.report?.source?.url)?e.report.source?.url??"":"",n=h=>h.stopPropagation(),l=t==="card"||this.compact||this.tight,c=`apply-auto-note-${t}-${e.id}`;return r`<sl-dropdown
      hoist
      data-testid="apply-menu"
      @click=${n}
      @sl-show=${()=>{this.loadApplyDoc()}}
      @sl-select=${h=>this.onApplySelect(e,h.detail.item.value,h.currentTarget)}
    >
      <button slot="trigger" type="button" class="btn sm" data-testid="apply-btn" data-tutorial=${t==="header"?"resumes-apply":o} aria-label="Apply to ${e.job}" title=${l?"Apply":o}>
        <sl-icon name="send" aria-hidden="true"></sl-icon>${l?o:"Apply"}<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
      </button>
      <sl-menu aria-label="Apply">
        <sl-menu-item value="auto" data-testid="apply-auto" data-tutorial=${t==="header"?"resumes-apply-auto":o} ?disabled=${!i.enabled} aria-describedby=${i.note?c:o}><sl-icon slot="prefix" name="magic" aria-hidden="true"></sl-icon>${i.text}</sl-menu-item>
        ${i.note?r`<div class="apply-auto-note" role="none" id=${c} data-testid="apply-auto-note"><sl-icon name="info-circle" aria-hidden="true"></sl-icon><span>${i.note}</span></div>`:o}
        <sl-menu-item value="open" data-testid="apply-open-listing" ?disabled=${!a}><sl-icon slot="prefix" name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open listing</sl-menu-item>
        <sl-menu-item value="details" data-testid="apply-copy-details"><sl-icon slot="prefix" name="clipboard" aria-hidden="true"></sl-icon>Copy application details</sl-menu-item>
      </sl-menu>
    </sl-dropdown>`}onApplySelect(e,t,s){if(this.applyTrigger=s.querySelector('[data-testid="apply-btn"]'),t==="open"){const n=e.report?.source?.url;ne(n)&&window.open(n,"_blank","noopener");return}if(t==="details"){this.updateComplete.then(()=>this.renderRoot.querySelector("hud-apply-details")?.show(e));return}const i=this.applyDoc?.missions.find(n=>n.app_id===e.id),a=Et(e,i,this.applyDoc,this.applyLive.value);a.enabled&&this.updateComplete.then(async()=>{const n=this.renderRoot.querySelector("hud-apply-card");n&&(a.mode==="show"?n.show():n.start(e,i),await n.updateComplete,v("resumes:apply-opened"))})}applyChip(e){const t=this.applyDoc?.missions.find(a=>a.app_id===e.id),s=this.applyLive.value;if(s&&s.app_id===e.id&&ue(s))return r`<hud-chip tone="accent" data-testid="mission-apply-chip">Auto-apply in progress</hud-chip>`;const i=t?.last_attempt;return i?.state==="submitted"?r`<hud-chip tone="ok" data-testid="mission-apply-chip">Auto-applied ${ee(i.submitted_ms??i.started_ms)}</hud-chip>`:t?.maybe_applied?r`<hud-chip tone="warn" data-testid="mission-apply-chip">May have been sent ${ee(t.maybe_applied.at_ms)}</hud-chip>`:o}onApplyClose(e){const t=this.applyTrigger;this.updateComplete.then(()=>{if(e==="activity"){const s=document.querySelector('[data-testid="activity-apply"]')??document.querySelector("hud-app")?.shadowRoot?.querySelector('[data-testid="activity-apply"]');if(s&&s.getClientRects().length)return s.focus()}t?.isConnected?t.focus():this.renderRoot.querySelector('[data-testid="apply-btn"]')?.focus()})}openGenerator(e,t){this.updateComplete.then(()=>this.renderRoot.querySelector("hud-generator")?.show(e,t))}onGeneratorClose(){this.updateComplete.then(()=>this.renderRoot.querySelector('[data-testid="generate-btn"]')?.focus())}renderViewer(){const e=this.current();return r`<dialog
      class="viewer"
      data-testid="viewer"
      aria-labelledby="viewer-title"
      @cancel=${t=>{t.preventDefault(),this.closeViewer()}}
      @keydown=${t=>{(t.key==="ArrowLeft"||t.key==="ArrowRight")&&(t.preventDefault(),this.stepViewer(t.key==="ArrowLeft"?-1:1))}}
    >
      <div class="vbar">
        <button type="button" class="btn sm icon-only" aria-label="Previous mission" title="Previous mission (←)" @click=${()=>this.stepViewer(-1)}><sl-icon name="arrow-left" aria-hidden="true"></sl-icon></button>
        <button type="button" class="btn sm icon-only" aria-label="Next mission" title="Next mission (→)" @click=${()=>this.stepViewer(1)}><sl-icon name="arrow-right" aria-hidden="true"></sl-icon></button>
        <span class="vtitle" id="viewer-title" data-testid="viewer-title">${e?`${e.job} · ${Q(e)}`:""}</span>
        <button
          type="button"
          class="btn sm"
          @click=${()=>{this.viewer.requestFullscreen?.().catch(()=>S.show({message:"Full screen was blocked by the browser.",variant:"error",key:"fullscreen"}))}}
        ><sl-icon name="fullscreen" aria-hidden="true"></sl-icon>True full screen</button>
        ${e?r`<a class="btn sm" href=${Se(e)} target="_blank" rel="noopener"><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>New tab</a>
              <a class="btn sm" href=${ye(e)} download=${Q(e)} @click=${()=>this.afterDownload()}><sl-icon name="download" aria-hidden="true"></sl-icon>Download</a>`:o}
        <button type="button" class="btn sm" data-testid="viewer-close" title="Close (Esc)" @click=${()=>this.closeViewer()}><sl-icon name="x-lg" aria-hidden="true"></sl-icon>Close</button>
      </div>
      ${e?r`<iframe title="Resume PDF, full screen" src=${zt(e)}></iframe>`:o}
    </dialog>`}render(){return r`<section aria-labelledby="resumes-h1">
      <div class="head stage-head">
        <h1 id="resumes-h1" tabindex="-1">${Rs.label}</h1>
        <sl-radio-group
          class="view-switch label-sr"
          size="small"
          label="View"
          name="resumes-view"
          aria-label="Resumes view"
          data-testid="resumes-view"
          data-tutorial="resumes-view"
          .value=${this.view}
          @sl-change=${e=>this.setView(e.target.value==="documents"?"documents":"missions")}
        >
          <sl-radio-button value="missions">Missions</sl-radio-button>
          <sl-radio-button value="documents">Documents</sl-radio-button>
        </sl-radio-group>
        <hud-learn-this area="resumes"></hud-learn-this>
      </div>
      <hud-tutorial-nudge area="resumes"></hud-tutorial-nudge>
      ${this.renderCommand()}
      <hud-documents ?hidden=${this.view!=="documents"} .active=${this.view==="documents"} @hud-documents-missions=${()=>{this.goToMissions()}}></hud-documents>
      <div class="main" ?hidden=${this.view==="documents"}>
        <div class="c-missions">${this.renderMissions()}</div>
        <div class="c-insights">${this.renderInsights()}</div>
        <div class="c-preview">${this.renderPreview()}</div>
      </div>
      ${this.renderViewer()} ${this.renderOptionsDialog()}
      <hud-generator @hud-generator-close=${()=>this.onGeneratorClose()}></hud-generator>
      <hud-apply-card @hud-apply-close=${e=>this.onApplyClose(e.detail?.origin)}></hud-apply-card>
      <hud-apply-details @hud-apply-details-close=${()=>this.onApplyClose()}></hud-apply-details>
    </section>`}};p.styles=[Wt.styles,V,Ps,Ce,ki,I`
      :host {
        container-type: inline-size;
      }
      /* desktop-security-hardening D4: why Auto-apply is off on this board, under the disabled item. */
      .apply-auto-note {
        display: flex;
        gap: var(--sp-2);
        align-items: flex-start;
        max-width: 18rem;
        padding: var(--sp-1) var(--sp-4) var(--sp-2);
        font-size: var(--fs-sm);
        line-height: 1.4;
        color: var(--muted);
      }
      .apply-auto-note sl-icon {
        flex: none;
        margin-top: 0.15em;
      }
      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-3) var(--sp-6);
        margin-bottom: var(--sp-4);
      }
      .head h1 {
        margin: 0;
      }
      /* add-documents-library (D1): Missions | Documents, between the heading and Learn this. */
      .view-switch {
        margin-right: auto;
      }
      @media (max-width: 599px) {
        .view-switch {
          order: 3;
          flex: 1 0 100%;
          margin-right: 0;
        }
        .view-switch sl-radio-button {
          flex: 1 1 0;
        }
        .view-switch::part(button-group) {
          display: flex;
          width: 100%;
        }
      }
      .command[hidden],
      .main[hidden] {
        display: none;
      }
      /* A Shoelace control named by its label, the label visually hidden (status, Resume view). */
      .label-sr::part(form-control-label) {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: 0;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      /* Icons are decoration: a hit lands on the button itself (the tutorials' coach-mark probe). */
      .btn sl-icon {
        pointer-events: none;
      }
      .command {
        margin-bottom: var(--sp-4);
      }
      /* Launch stays on the job-link row at every width (audit round 5, T1). */
      .cmd-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: var(--sp-2);
      }
      .cmd-row input {
        min-width: 0;
        min-height: var(--ctl-lg);
      }
      .cmd-row .btn {
        min-height: var(--ctl-lg);
      }
      .cmd-tools {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-top: var(--sp-2);
      }
      /* Paste JD · Describe · Attach: one segmented group; the open one shows the expanded state. */
      .seg {
        display: inline-flex;
        flex-wrap: nowrap;
      }
      .seg .btn {
        border-radius: 0;
      }
      .seg .btn:first-child {
        border-start-start-radius: var(--radius);
        border-end-start-radius: var(--radius);
      }
      .seg .btn:last-child {
        border-start-end-radius: var(--radius);
        border-end-end-radius: var(--radius);
      }
      /* Joined: one shared edge between neighbours, drawn in the accent when either side is active. */
      .seg .btn + .btn {
        border-inline-start-width: 0;
      }
      .seg .btn + .btn:hover,
      .seg .btn + .btn[aria-expanded='true'] {
        box-shadow: -1px 0 0 var(--accent);
      }
      .seg .btn:hover,
      .seg .btn:focus-visible,
      .seg .btn[aria-expanded='true'] {
        position: relative;
        z-index: 1;
      }
      .seg .short {
        display: none;
      }
      @container (max-width: 700px) {
        .seg {
          display: flex;
          width: 100%;
        }
        .seg .btn {
          flex: 1 1 auto;
          min-width: 0;
          padding-inline: var(--sp-1);
        }
        .seg .btn sl-icon {
          display: none;
        }
        .seg .long {
          display: none;
        }
        .seg .short {
          display: inline;
        }
      }
      .cmd-tools .keys {
        margin-left: auto;
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-3);
      }
      /* p2-16: keyboard hints mean nothing on a touch screen. */
      @media (hover: none) {
        .cmd-tools .keys {
          display: none;
        }
      }
      kbd {
        font: var(--fs-xs) var(--font);
        border: 1px solid var(--line-2);
        border-bottom-width: 2px;
        padding: 0 var(--sp-1);
        border-radius: var(--radius-sm);
      }
      .expander {
        margin-top: var(--sp-3);
        padding-top: var(--sp-3);
        border-top: var(--border);
      }
      .jd-grid {
        display: grid;
        grid-template-columns: minmax(0, 3fr) minmax(220px, 2fr);
        gap: var(--sp-4);
      }
      .jd-side {
        display: grid;
        align-content: start;
        gap: var(--sp-3);
      }
      .jd-side .field + .field {
        margin-top: 0;
      }
      /* The launch error sits under the link row with its action (Paste JD instead). */
      #launch-error {
        flex-wrap: wrap;
        gap: var(--sp-2);
        margin-top: var(--sp-2);
        font-size: var(--fs-sm);
      }
      .scanline {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: var(--sp-2);
        margin: var(--sp-2) 0;
      }
      .big {
        font-size: var(--fs-xl);
        font-weight: var(--fw-strong);
        font-variant-numeric: tabular-nums;
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
      }
      /* The count is on the type scale (audit round 4, S11). */
      .chips small {
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .none {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .batch-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2) var(--sp-3);
      }
      .batch-head .batch-help {
        flex-basis: 100%;
      }
      .batch-head hud-chip {
        max-width: 100%;
        min-width: 0;
      }
      .batch-list {
        display: grid;
        gap: var(--sp-1);
        margin-top: var(--sp-2);
        max-height: 240px;
        overflow: auto;
      }
      .batch-item {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        min-height: var(--ctl-sm);
        margin: 0;
        text-transform: none;
        letter-spacing: var(--track-tight);
        color: var(--text);
        font-size: var(--fs-sm);
      }
      .batch-item .bpath {
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .batch-invalid {
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      /* Three columns when there is room; the preview stays large (>= 600 x 600 at 1440). */
      .main {
        display: grid;
        gap: var(--sp-4);
        /* 256px: a card with a listing link keeps its notes field at least 24px wide (7.1 probe). */
        grid-template-columns: 256px minmax(0, 1fr);
        grid-template-areas: 'missions preview' 'insights preview';
        align-items: start;
      }
      @container (min-width: 1100px) {
        .main {
          grid-template-columns: 280px 240px minmax(0, 1fr);
          grid-template-areas: 'missions insights preview';
        }
      }
      /* p2-1: a narrow stage (a phone, or beside the assistant) stacks the JD and its fields. */
      @container (max-width: 700px) {
        .jd-grid {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      @container (max-width: 700px) {
        .main {
          grid-template-columns: minmax(0, 1fr);
          grid-template-areas: 'missions' 'preview' 'insights';
        }
      }
      /* With the assistant open beside a narrow stage (its side panel, from 1024px), only the resume
         shows, as with the old chat dock: the assistant is there to discuss it (round 5, T1; 7.1;
         integration D1). Behind the phone's drawer the stage keeps its own layout. */
      @container (max-width: 700px) {
        :host([asking-side]) .main {
          grid-template-areas: 'preview';
        }
        :host([asking-side]) .c-missions,
        :host([asking-side]) .c-insights {
          display: none;
        }
      }
      .c-missions {
        grid-area: missions;
        min-width: 0;
      }
      .c-insights {
        grid-area: insights;
        min-width: 0;
      }
      /* ats-align D3: the ATS score and Skill confidence panels are compact (tokens only, this
         stage only): tighter padding and rhythm; chips keep their target size, focus rings stay. */
      .c-insights .panel {
        padding: var(--sp-3);
      }
      .c-insights .panel + .panel {
        margin-top: var(--sp-3);
      }
      .c-insights h2 {
        margin-bottom: var(--sp-2);
      }
      .c-insights .gauge {
        gap: var(--sp-1) var(--sp-3);
      }
      .c-insights dl.readouts {
        gap: var(--sp-0) var(--sp-2);
      }
      .c-insights .sub {
        margin: var(--sp-2) 0 var(--sp-1);
      }
      .c-insights .target {
        margin-top: var(--sp-2);
      }
      .c-insights .conf,
      .c-insights .round {
        gap: var(--sp-1) var(--sp-2);
      }
      .c-preview {
        grid-area: preview;
        min-width: 0;
      }
      .inflight {
        display: grid;
        gap: var(--sp-2);
        margin-bottom: var(--sp-2);
      }
      .pending {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        gap: var(--sp-1) var(--sp-2);
        align-items: center;
        width: 100%;
        padding: var(--sp-2);
        border: 1px dashed var(--accent);
        border-radius: var(--radius);
        background: var(--panel-2);
        color: var(--text);
        font: var(--fs-sm) / var(--lh-tight) var(--font);
        text-align: left;
        cursor: pointer;
      }
      .pending:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .pending .spin {
        color: var(--accent);
      }
      /* The same 2-line title as a built mission (audit round 5, T7). */
      .pending .pj {
        display: -webkit-box;
        font-weight: var(--fw-strong);
        overflow: hidden;
        overflow-wrap: anywhere;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
      }
      .pending .pt {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .pending .ps {
        grid-column: 1 / -1;
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .missions {
        display: grid;
        gap: var(--sp-2);
      }
      .mcard {
        display: grid;
        gap: var(--sp-1);
        padding: var(--sp-2);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        cursor: pointer;
      }
      .mcard:hover {
        border-color: var(--line-2);
        background: var(--panel-3);
      }
      .mcard.active {
        border-color: var(--accent);
      }
      /* The title is on its own row, up to 2 lines, and is the Open control (audit round 4, S9). */
      .mcard .job {
        display: -webkit-box;
        min-width: 0;
        min-height: var(--target-min);
        padding: 0;
        overflow: hidden;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow-wrap: anywhere;
        border: 0;
        border-radius: var(--radius-sm);
        background: none;
        color: var(--text);
        font: var(--fw-strong) var(--fs-md) / var(--lh-tight) var(--font);
        text-align: left;
        cursor: pointer;
      }
      .mcard .job:hover {
        text-decoration: underline;
        text-underline-offset: 3px;
      }
      .mcard .job:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      /* track-applications-from-gmail: the last move came from an email (evidence in the tip). */
      .mcard .gmail-tag {
        display: inline-flex;
        align-items: center;
        padding-inline-start: var(--sp-2);
        border-radius: var(--radius-pill);
        background: var(--panel-3);
        color: var(--text);
        font-size: var(--fs-xs);
      }
      .mcard .ats {
        color: var(--ok);
        font-variant-numeric: tabular-nums;
      }
      .mcard .ats.mid {
        color: var(--accent);
      }
      .mcard .ats.low {
        color: var(--bad);
      }
      .mcard .dl {
        gap: var(--sp-1);
        padding-inline: var(--sp-1);
        font-variant-numeric: tabular-nums;
      }
      /* One row on every card, so cards in a list keep one height (audit round 5, T7): the status
         select shrinks before anything wraps. */
      /* no-hidden-text resumes-7: "From Gmail" did not fit beside the status and the % in a desktop
         column (it ran past the card), so it sits with the card's other tags below; this row keeps
         one line. */
      .mcard .meta {
        display: flex;
        flex-wrap: nowrap;
        align-items: center;
        gap: var(--sp-1);
        min-width: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* p2-11: the status and the % read as two values, not one. */
      .mcard .meta sl-select + .ats {
        margin-inline-start: var(--sp-1);
      }
      .mcard .meta > * {
        flex: none;
      }
      /* The status is the row's most important value: it never gives way (round 6 U5). */
      /* A small sl-select (polish G3): wide enough for "Interview" and "Archived", never shrinking. */
      .mcard .meta sl-select {
        flex: 0 0 auto;
        /* 116px: "Interview" fits, and so does the % in the 1024 card (q2-1). */
        width: calc(var(--sp-12) * 2 + var(--sp-4) + var(--sp-1));
      }
      /* The notes take what is left; with many tags the row wraps rather than squeezing them away. */
      .mcard input.notes {
        width: 100%;
        min-width: 0;
        min-height: var(--ctl-sm);
        height: var(--ctl-sm);
        padding: 0 var(--sp-2);
        font-size: var(--fs-sm);
      }
      /* q2-1 (polish F2): one row: the notes take what is left, then download, the optional listing
         link and delete, each at its own size. Tags have their own line below. In a narrow card the
         row wraps: the notes field is never squeezed to an empty box. */
      .mcard .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .mcard .row > * {
        flex: none;
      }
      .mcard .row > input.notes {
        flex: 1 1 3.25rem;
        width: auto;
        min-width: 3.25rem;
      }
      /* no-hidden-text resumes-4 / detail-6: once it holds a note (saved or being typed) the field
         gets its own full-width line, never under 8rem (a 36px field showed five letters of a
         note); download, apply, the listing link and delete sit under it. */
      .mcard .row > input.notes:not(:placeholder-shown) {
        flex: 1 1 100%;
        min-width: 8rem;
      }
      /* F1 removed the legacy .tag (q9-2): counts in a heading are sl-badge, the score's job a hud-chip.
         Both keep their own case and spacing, not the h2's uppercase caps (text-transform inherits
         into their shadow roots). */
      h2 sl-badge,
      h2 hud-chip,
      #batch-count {
        text-transform: none;
        letter-spacing: normal;
        vertical-align: middle;
      }
      /* ats-align D1: the job name sits on its own line under "ATS score" and wraps (hud-chip wrap),
         so a long company is always read in full (no tooltip: nothing is hidden). */
      h2 .head-chip {
        flex-basis: 100%;
        max-width: 100%;
        min-width: 0;
      }
      .mcard .tags {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
      }
      .mcard .row .push {
        margin-left: auto;
      }
      .mcard sl-badge sl-icon {
        margin-inline-end: var(--sp-1);
      }
      .funnel,
      .intel {
        display: grid;
        gap: var(--sp-1);
        font-size: var(--fs-sm);
      }
      .frow {
        display: grid;
        grid-template-columns: 80px minmax(0, 1fr) auto;
        gap: var(--sp-2);
        align-items: center;
      }
      /* no-hidden-text review: a long skill ("internationalization") wraps in its 80px column
         instead of running under the bar beside it. */
      .frow > :first-child {
        min-width: 0;
        overflow-wrap: anywhere;
        hyphens: auto;
      }
      .fbar {
        height: var(--sp-1);
        border-radius: var(--radius-pill);
        background: var(--line);
        overflow: hidden;
      }
      .fbar i {
        display: block;
        height: 100%;
        background: var(--muted);
      }
      .intel-item.common .fbar i {
        background: var(--accent);
      }
      .num {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .funnel-text {
        margin: 0;
        color: var(--text);
        font-variant-numeric: tabular-nums;
      }
      .gauge {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-4);
      }
      .gauge .v {
        font-size: var(--fs-3xl);
        font-weight: var(--fw-strong);
        font-variant-numeric: tabular-nums;
      }
      .gauge .v.ok {
        color: var(--ok);
      }
      .gauge .v.mid {
        color: var(--accent);
      }
      .gauge .v.low {
        color: var(--bad);
      }
      dl.readouts {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: var(--sp-1) var(--sp-3);
        margin: 0;
        font-size: var(--fs-sm);
      }
      dl.readouts dt {
        color: var(--muted);
      }
      dl.readouts dd {
        margin: 0;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      /* ats-align D2: the Headline wraps to two lines; its tooltip has the full text. */
      dl.readouts dd.clamp {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
      }
      /* A clamped headline is read in full by keyboard too: it takes focus and its tooltip opens.
         The ring is drawn inside, so the clamp's overflow can't cut it off. */
      dl.readouts dd.clamp span[tabindex]:focus-visible {
        outline: var(--focus-outline);
        outline-offset: calc(var(--focus-width) * -1);
      }
      .target {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        margin-top: var(--sp-3);
        font-size: var(--fs-sm);
      }
      .target.ok {
        color: var(--ok);
      }
      .target.low {
        color: var(--accent);
      }
      .conf {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 80px auto;
        gap: var(--sp-2);
        align-items: center;
        font-size: var(--fs-sm);
      }
      .lvl {
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .round {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        gap: var(--sp-2);
        font-size: var(--fs-sm);
      }
      .round .best {
        color: var(--ok);
      }
      .preview-panel {
        position: relative;
        min-height: min(640px, calc(100dvh - 260px));
        padding: var(--sp-4);
      }
      .detail-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-2);
      }
      .detail-head .title {
        font-size: var(--fs-lg);
        font-weight: var(--fw-strong);
        cursor: text;
      }
      .detail-head .title-row {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-width: 0;
        max-width: 100%;
        overflow-wrap: anywhere;
      }
      .detail-head .rename-btn {
        min-width: 24px;
        min-height: 24px;
        flex-shrink: 0;
      }
      .detail-head form.rename {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        flex: 1 1 18rem;
        min-width: 0;
        max-width: 100%;
      }
      .detail-head .rename-input {
        flex: 1 1 12rem;
        min-width: 0;
        font-size: var(--fs-md);
        font-weight: var(--fw-strong);
      }
      .detail-head .rename-error {
        flex-basis: 100%;
        margin: 0;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      .detail-head .company-wrap,
      .detail-head .role-wrap {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1);
        max-width: 100%;
        min-width: 0;
      }
      /* no-hidden-text resumes-1 (D2, D3): a long company or role wraps inside the pane, from the
         start edge (a .btn is nowrap and centred, which spilled it out on both sides). */
      .detail-head .company-btn,
      .detail-head .role-btn {
        min-height: 24px;
        min-width: 24px;
        max-width: 100%;
        height: auto;
        padding-block: var(--sp-1);
        justify-content: flex-start;
        color: var(--muted);
        text-align: start;
        white-space: normal;
        overflow-wrap: anywhere;
      }
      .detail-head .company-btn sl-icon,
      .detail-head .role-btn sl-icon {
        flex: none;
      }
      .detail-head .company-btn.empty,
      .detail-head .role-btn.empty {
        font-style: italic;
      }
      .detail-head .field-mark {
        font-size: var(--fs-xs);
        color: var(--muted);
      }
      .detail-head .field-saved {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        font-size: var(--fs-xs);
        color: var(--ok);
      }
      .detail-head form.head-field {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        /* no-hidden-text resumes-8: the whole header line while open, so a long value can be read. */
        flex: 1 1 100%;
        min-width: 0;
        max-width: 100%;
      }
      .detail-head form.head-field .field-input {
        flex: 1 1 10rem;
        min-width: 0;
      }
      .detail-head form.head-field .field-error {
        flex-basis: 100%;
        margin: 0;
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      .headline-origin,
      .summary-origin {
        margin: var(--sp-1) 0 0;
      }
      .summary-origin {
        max-width: 100%;
        overflow-wrap: anywhere;
      }
      /* The AI badge: the role button's field-mark, boxed so it reads apart from "Claude". */
      .summary-origin .field-mark {
        margin-inline-start: var(--sp-1);
        padding: 0 var(--sp-1);
        border: 1px solid var(--line-2);
        border-radius: var(--radius-sm);
        font-size: var(--fs-xs);
        color: var(--muted);
      }
      /* "Claude's polish refused" and its tip icon wrap as one unit. */
      .summary-origin .refused {
        white-space: nowrap;
      }
      .detail-head .src {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .detail-actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
        margin-left: auto;
        /* add-resume-rebuild: the row moves under the title as a whole instead of shrinking and
           wrapping its own buttons beside a long title. */
        flex-shrink: 0;
        max-width: 100%;
      }
      .doc-tabs {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-2);
      }
      iframe.preview {
        display: block;
        width: 100%;
        height: max(640px, calc(100dvh - 260px));
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .preview-empty {
        display: grid;
        place-content: center;
        justify-items: center;
        gap: var(--sp-2);
        min-height: 480px;
        color: var(--muted);
        text-align: center;
      }
      .building {
        position: absolute;
        inset: 0;
        z-index: 1;
        display: grid;
        place-content: center;
        justify-items: center;
        gap: var(--sp-2);
        border-radius: var(--radius-lg);
        background: var(--panel);
        text-align: center;
      }
      .building .step {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .doc-pane {
        max-height: max(640px, calc(100dvh - 260px));
        overflow: auto;
      }
      .doc-sec {
        margin: var(--sp-3) 0 var(--sp-1);
        color: var(--muted);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      .doc-line {
        display: block;
        width: 100%;
        padding: var(--sp-1) var(--sp-2);
        border: 1px solid transparent;
        border-radius: var(--radius);
        background: none;
        color: var(--text);
        font: var(--fs-sm) / var(--lh) var(--font);
        text-align: left;
        cursor: text;
      }
      .doc-line:hover {
        border-color: var(--line-2);
      }
      /* The pane scrolls (overflow: auto), so an outline would be clipped: the inset ring (D5). */
      .doc-line:focus-visible {
        outline: none;
        box-shadow: var(--focus-ring-inset);
      }
      .doc-line.overridden {
        border-left: 2px solid var(--accent);
      }
      .doc-line.rebuilding {
        opacity: 0.6;
      }
      .tagx {
        margin-left: var(--sp-2);
        color: var(--accent);
        font-size: var(--fs-xs);
      }
      .line-editor {
        display: grid;
        gap: var(--sp-1);
        margin: var(--sp-1) 0 var(--sp-2);
        padding: var(--sp-2);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .build-warnings {
        display: flex;
        gap: var(--sp-2);
        align-items: flex-start;
        margin-bottom: var(--sp-2);
        padding: var(--sp-2);
        border: 1px solid rgb(var(--warn-rgb) / 0.6);
        border-radius: var(--radius);
        background: rgb(var(--warn-rgb) / 0.08);
        font-size: var(--fs-sm);
      }
      .build-warnings sl-icon {
        flex: none;
        /* Centred on the first line of text, which is 1lh tall. */
        height: 1lh;
        color: var(--warn);
      }
      .build-warnings p {
        margin: 0;
      }
      .build-warnings ul {
        margin: var(--sp-1) 0;
        padding-left: var(--sp-4);
        overflow-wrap: anywhere;
      }
      /* add-resume-rebuild: the stale notice (calm: info, not an error), Rebuild all, the fit summary */
      .stale-notice {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
        align-items: center;
        margin-bottom: var(--sp-2);
        padding: var(--sp-2);
        border: 1px solid rgb(var(--info-rgb) / 0.5);
        border-radius: var(--radius);
        background: rgb(var(--info-rgb) / 0.08);
      }
      .stale-notice sl-icon {
        flex: none;
        color: var(--info);
      }
      .stale-notice p {
        flex: 1 1 16rem;
        margin: 0;
      }
.more-wrap {
        display: inline-flex;
      }
      .missions-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--sp-2);
      }
      .missions-head h2 {
        margin-bottom: 0;
      }
      /* no-hidden-text resumes-3: "Rebuild all stale (64 · 10 hidden)" wraps in the narrow column
         instead of spilling out on both sides. */
      .missions-head .rebuild-stale {
        max-width: 100%;
        height: auto;
        padding-block: var(--sp-1);
        justify-content: flex-start;
        text-align: start;
        white-space: normal;
      }
      .missions-head .rebuild-stale sl-icon {
        flex: none;
      }
      .rebuild-all {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        font-size: var(--fs-sm);
      }
      .fit-summary {
        margin-bottom: var(--sp-2);
        font-size: var(--fs-sm);
        color: var(--muted);
      }
      .fit-summary.over {
        color: var(--warn);
      }
      .fit-summary summary {
        cursor: pointer;
        min-height: 24px;
      }
      .fit-summary ul {
        margin: var(--sp-1) 0;
        padding-left: var(--sp-4);
      }
      .launch-options {
        margin-top: var(--sp-2);
      }
      .launch-options summary {
        cursor: pointer;
        min-height: 24px;
        font-weight: var(--fw-strong);
      }
      .launch-options .switches,
      .opts-sections {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2) var(--sp-3);
        margin: var(--sp-2) 0 0;
      }
      .opts-dialog::part(body) {
        display: grid;
        gap: var(--sp-3);
      }
      .opts-dialog sl-radio-group::part(form-control-input) {
        flex-wrap: wrap;
      }
      .opts-foot {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: var(--sp-2);
      }
      .stale {
        margin-bottom: var(--sp-2);
        padding: var(--sp-2);
        border: 1px solid rgb(var(--bad-rgb) / 0.5);
        border-radius: var(--radius);
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      dialog.viewer {
        width: 100vw;
        max-width: 100vw;
        height: 100dvh;
        max-height: 100dvh;
        margin: 0;
        padding: 0;
        border: 0;
        background: var(--bg);
        color: var(--text);
      }
      dialog.viewer[open] {
        display: flex;
        flex-direction: column;
      }
      dialog.viewer::backdrop {
        background: rgb(var(--shadow-rgb) / 0.8);
      }
      .vbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        padding: var(--sp-2) var(--sp-3);
        border-bottom: var(--border);
      }
      /* no-hidden-text resumes-6 (D2): the title wraps, on its own line when narrow (it shrank to
         "K." at 390 beside the buttons). */
      .vbar .vtitle {
        flex: 1 1 16rem;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      dialog.viewer iframe {
        flex: 1;
        width: 100%;
        border: 0;
      }
    `];p.KEPT=["url","text","job","jobAuto","headline","pages","mode","panel","scan","scanState","launchError","jobError","textError","active","docTab","editing","editError","notesDraft","filter","qDraft","windowSize","filtersOpen"];p.BLANK={url:"",text:"",job:"",jobAuto:"",headline:"",pages:"",mode:"jd",panel:"none",scan:null,scanState:"idle",launchError:null,jobError:"",textError:"",active:null,docTab:"pdf",editing:null,editError:"",notesDraft:new Map,filter:Z,qDraft:"",windowSize:O,filtersOpen:!1};u([d()],p.prototype,"apps",2);u([d()],p.prototype,"renameState",2);u([d()],p.prototype,"fieldEdit",2);u([d()],p.prototype,"fieldSaved",2);u([d()],p.prototype,"stats",2);u([d()],p.prototype,"loaded",2);u([d()],p.prototype,"profileEmpty",2);u([d()],p.prototype,"loadError",2);u([d()],p.prototype,"active",2);u([d()],p.prototype,"view",2);u([d()],p.prototype,"runs",2);u([d()],p.prototype,"follow",2);u([d()],p.prototype,"filter",2);u([d()],p.prototype,"qDraft",2);u([d()],p.prototype,"windowSize",2);u([d()],p.prototype,"painted",2);u([d()],p.prototype,"filtersOpen",2);u([d()],p.prototype,"denseList",2);u([d()],p.prototype,"now",2);u([d()],p.prototype,"applyDoc",2);u([d()],p.prototype,"applyDocFailed",2);u([d()],p.prototype,"url",2);u([d()],p.prototype,"text",2);u([d()],p.prototype,"job",2);u([d()],p.prototype,"headline",2);u([d()],p.prototype,"pages",2);u([d()],p.prototype,"mode",2);u([d()],p.prototype,"panel",2);u([d()],p.prototype,"scan",2);u([d()],p.prototype,"scanState",2);u([d()],p.prototype,"launching",2);u([d()],p.prototype,"launchError",2);u([d()],p.prototype,"jobError",2);u([d()],p.prototype,"textError",2);u([d()],p.prototype,"batch",2);u([d()],p.prototype,"batchName",2);u([d()],p.prototype,"batchChecked",2);u([d()],p.prototype,"batchBusy",2);u([d()],p.prototype,"batchError",2);u([d()],p.prototype,"docTab",2);u([d()],p.prototype,"editing",2);u([d()],p.prototype,"editBusy",2);u([d()],p.prototype,"editError",2);u([d()],p.prototype,"rebuilding",2);u([d()],p.prototype,"buildState",2);u([d()],p.prototype,"rebuildReq",2);u([d()],p.prototype,"allState",2);u([d()],p.prototype,"optsFor",2);u([d()],p.prototype,"optsDraft",2);u([d()],p.prototype,"optsSaved",2);u([d()],p.prototype,"optsProfile",2);u([d()],p.prototype,"optsLoading",2);u([d()],p.prototype,"optsSaving",2);u([d()],p.prototype,"optsError",2);u([d()],p.prototype,"optsLoadFailed",2);u([d()],p.prototype,"launchSections",2);u([d()],p.prototype,"notesDraft",2);u([d()],p.prototype,"asking",2);u([d()],p.prototype,"beside",2);u([d()],p.prototype,"first",2);u([d()],p.prototype,"compact",2);u([d()],p.prototype,"previewW",2);u([fe("#url")],p.prototype,"urlInput",2);u([fe("#jd")],p.prototype,"textInput",2);u([fe("#job")],p.prototype,"jobInput",2);u([fe("#batch-file")],p.prototype,"batchInput",2);u([fe("dialog.viewer")],p.prototype,"viewer",2);p=u([W("hud-stage-resumes")],p);export{p as HudStageResumes};
