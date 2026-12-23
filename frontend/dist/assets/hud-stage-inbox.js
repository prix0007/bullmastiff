import{f as K,bf as y,q as z,r as c,t as D,i as V,O as b,ax as B,aO as m,g as J,d as $,b as Q,c as g,V as f,aQ as Y,N as k,aX as X,bg as Z,e as a,bh as ee,A as d,bi as U,a2 as I,bj as te,aa as se,W as ie,b9 as u,bb as C,a1 as j,bc as ae,a8 as x,Q as ne,U as oe,ai as re}from"./app.js";import{S as G}from"./stage-element.js";import{B as le,b as de}from"./busy-controller.js";import{o as ce}from"./outreach-styles.js";import{t as pe}from"./assistant-item.js";import"./hud-clamp.js";function F(e){return(e||"neutral").replace(/_/g," ")}const q=e=>Math.max(-1,Math.min(1,e||0));function M(e){const t=q(e.net_sentiment);return[{k:"Response",v:`${e.replied} of ${e.contacted} replied`},{k:"Rate",v:`${Math.round(e.response_rate*100)}%`},{k:"Median reply",v:e.median_hours_to_reply==null?"—":e.median_hours_to_reply<1?"< 1h":`${e.median_hours_to_reply.toFixed(0)}h`},{k:"Net sentiment",v:`${t>=0?"+":""}${t.toFixed(2)}`}]}function he(e,t){const s=Math.max(1,t);return Object.entries(e).map(([i,n])=>({label:i,n,text:`${n} ${F(i)}`,bar:t>=3?Math.round(100*n/s):null}))}function ue(e){return Math.round((q(e)+1)*50)}function me(e){return e.new?`${e.new} new repl${e.new===1?"y":"ies"}`:"No new replies"}function A(e){const t=F(e);return t.charAt(0).toUpperCase()+t.slice(1)}function E(e){return e==="interview"||e==="positive"?"success":e==="rejection"?"danger":"neutral"}const R={list:(e={},t)=>{const s=new URLSearchParams;return e.decision&&s.set("decision",e.decision),e.before!=null&&s.set("before",String(e.before)),s.set("limit",String(e.limit??50)),K("GET",`/api/tracking/log?${s}`,void 0,t)}},O=["moved","no_change","needs_you","skipped","waiting","undone"],ge={moved:"Moved",no_change:"No change",needs_you:"Needs you",skipped:"Skipped",waiting:"Waiting",undone:"Undone"},_=e=>ge[e]??e,N=e=>`#inbox-log-${e}`;function L(e){if(e==="#inbox")return"all";if(e==="#inbox-needs-you")return"needs_you";const t=/^#inbox-log-([a-z_]+)$/.exec(e);if(!t)return null;const s=t[1];return s==="all"||O.includes(s)?s:null}function be(e){return e.from_status&&e.to_status?`${y(e.from_status)} → ${y(e.to_status)}`:""}const fe={ack:"Acknowledgment",interview:"Interview",assessment:"Assessment",rejection:"Rejection",offer:"Offer",none:"No stage"},H=e=>`${Math.round(e*100)}%`;function ve(e){return[e.label?fe[e.label]??e.label[0].toUpperCase()+e.label.slice(1):"",e.sentiment??"",e.confidence==null?"":H(e.confidence)].filter(Boolean).join(" · ")}function we(e){return e.by==="agent"&&e.confidence!=null?`Agent ${H(e.confidence)}`:null}const $e={agent:"the agent",guard:"the safety guard",you:"you",system:"the app"};function ye(e){const t=e.evidence.length?` Phrases: ${e.evidence.map(s=>`“${s}”`).join(", ")}.`:"";return`${e.reason||"No reason given."} Decided by ${$e[e.by]??e.by}.${t}`}const P={ai_off:"AI is off",signed_out:"Claude Code is not signed in",limit:"The usage limit was reached",offline:"The AI provider was offline",timeout:"The AI provider timed out",budget:"More than this check reads"};function ke(e,t){const s=`${e} ${e===1?"email":"emails"} waiting for the agent`;return t&&P[t]?`${s} · ${P[t]}`:s}function xe(e){return e==="ai_off"||e==="signed_out"||e==="limit"?"settings":"check"}var _e=Object.defineProperty,Se=Object.getOwnPropertyDescriptor,h=(e,t,s,i)=>{for(var n=i>1?void 0:i?Se(t,s):t,r=e.length-1,o;r>=0;r--)(o=e[r])&&(n=(i?o(t,s,n):o(n))||n);return i&&n&&_e(t,s,n),n};const Ce=e=>e==="assessment"?"interview":U.some(t=>t.value===e)?e:"other",T=50,w=e=>{const t=Number(e.id.replace(/^gm-/,""));return Number.isInteger(t)&&t>0?t:null},je=z`
  hud-app-emails {
    display: block;
    min-width: 0;
  }
  .app-emails .panel-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  .app-emails .log-filters {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    margin-top: var(--sp-2);
  }
  .app-emails .log-filters a {
    min-height: var(--target-min);
  }
  .app-emails .log-filters a[aria-current='true'] {
    border-color: rgb(var(--accent-rgb) / 0.6);
    background: rgb(var(--accent-rgb) / 0.14);
    color: var(--text);
  }
  .app-emails .log-filters .count {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .app-emails .agent-wait {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-2);
    margin-top: var(--sp-2);
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid rgb(var(--accent-rgb) / 0.45);
    border-radius: var(--radius);
    background: rgb(var(--accent-rgb) / 0.08);
    font-size: var(--fs-sm);
  }
  /* The rows size to the panel, not the viewport (no-hidden-text inbox-1): the panel is narrow in
     Inbox's two columns (961-1279px) and around 481-800px too. */
  .app-emails .list {
    display: grid;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
    container: app-log / inline-size;
  }
  .log-row .line.head {
    flex-wrap: wrap;
  }
  .log-row .subj {
    min-width: 0;
    font-weight: var(--fw-strong);
    overflow-wrap: break-word;
  }
  @media (max-width: 30rem) {
    .log-row .subj {
      flex-basis: 100%;
      order: 1;
    }
  }
  /* Any narrow panel, whatever the viewport (Inbox's two columns, mid widths): the subject takes a
     row of its own under the chips, instead of a strip between the decision chip, the Agent chip
     and the time. */
  @container app-log (max-width: 520px) {
    .log-row .subj {
      flex-basis: 100%;
      order: 1;
    }
  }
  .log-row .line.sub,
  .log-row .line.why {
    min-width: 0;
    font-size: var(--fs-sm);
  }
  .log-row .line.sub .grow {
    overflow-wrap: anywhere;
  }
  /* One line (a dense list); hud-clamp shows the whole reason on hover and focus when it is cut. */
  .log-row .reason {
    min-width: 0;
  }
  .log-row .line.acts {
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .log-row .line.acts:empty {
    display: none;
  }
  .log-row.d-needs_you {
    border-left: 3px solid var(--accent);
  }
  .dchip {
    flex: none;
    padding: 0 var(--sp-1);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    font-size: var(--fs-xs);
    font-weight: var(--fw-strong);
    white-space: nowrap;
  }
  .dchip.d-moved {
    border-color: rgb(var(--ok-rgb) / 0.6);
    color: var(--ok);
  }
  .dchip.d-needs_you,
  .dchip.d-waiting {
    border-color: rgb(var(--accent-rgb) / 0.6);
    color: var(--accent);
  }
  .dchip.d-skipped,
  .dchip.d-no_change,
  .dchip.d-undone {
    color: var(--muted);
  }
  .ai-chip {
    flex: none;
    padding: 0 var(--sp-1);
    border: 1px solid rgb(var(--accent-rgb) / 0.5);
    border-radius: var(--radius-sm);
    color: var(--accent);
    font-size: var(--fs-xs);
    white-space: nowrap;
  }
  .log-row select.pick {
    width: auto;
    max-inline-size: 100%;
    min-height: var(--ctl-sm);
    color-scheme: dark;
  }
  /* Wide enough for the whole "Search missions" placeholder (no-hidden-text inbox-3). */
  .log-row input.search {
    width: 14rem;
    max-inline-size: 100%;
    min-height: var(--ctl-sm);
  }
  .log-skeleton {
    display: grid;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .log-skeleton .bone {
    height: 3.5rem;
    border-radius: var(--radius);
    background: rgb(var(--accent-rgb) / 0.06);
    animation: log-pulse 1.2s ease-in-out infinite;
  }
  @keyframes log-pulse {
    50% {
      opacity: 0.5;
    }
  }
  .app-emails .log-more {
    margin-top: var(--sp-2);
  }
  @media (prefers-reduced-motion: reduce) {
    .log-skeleton .bone {
      animation: none;
    }
  }
`;let p=class extends V{constructor(){super(...arguments),this.filter="all",this.entries=null,this.next=null,this.counts=null,this.ov=null,this.error="",this.paging=!1,this.checking=!1,this.busy=new Map,this.picks=new Map,this.kinds=new Map,this.searches=new Map,this.missions=[],this.gone=!1,this.seq=0,this.offSandbox=null,this.reload=()=>{this.load()},this.onHash=()=>{const e=L(location.hash);e&&(e!==this.filter&&this.show(e),location.hash!=="#inbox"&&this.updateComplete.then(()=>this.querySelector("#h-app-emails")?.scrollIntoView?.({block:"start"})))}}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),window.addEventListener(b.notificationsRefresh,this.reload),window.addEventListener("hud-app-emails-changed",this.reload),window.addEventListener("hashchange",this.onHash),this.offSandbox=B(()=>{this.entries=null,this.load()}),typeof location<"u"&&(this.filter=L(location.hash)??"all"),this.load()}disconnectedCallback(){super.disconnectedCallback(),window.removeEventListener(b.notificationsRefresh,this.reload),window.removeEventListener("hud-app-emails-changed",this.reload),window.removeEventListener("hashchange",this.onHash),this.offSandbox?.()}async load(){const e=++this.seq,t=this.filter==="all"?null:this.filter,[s,i]=await Promise.allSettled([m.overview(),R.list({decision:t,limit:T})]);if(e!==this.seq)return;if(s.status==="fulfilled")this.ov=s.value,this.gone=!1;else if(s.reason instanceof J&&s.reason.status===404){this.gone=!0;return}i.status==="fulfilled"?(this.entries=i.value.entries,this.next=i.value.next_before,this.counts=i.value.counts,this.error=""):$(i.reason)||(this.error=i.reason instanceof Error?i.reason.message:String(i.reason)),((this.ov?.needs_you??0)>0||(this.counts?.needs_you??0)>0||this.ov?.items.some(r=>r.state==="unmatched"))&&!this.missions.length&&this.loadMissions()}async loadMissions(){try{this.missions=(await Q.applications.list()).filter(e=>e.status!=="archived")}catch{}}show(e){this.filter=e,this.entries=null,this.next=null,this.load()}pick(e,t){e.preventDefault(),history.replaceState(null,"",N(t)),t!==this.filter&&this.show(t)}async more(){if(this.paging||this.next==null)return;this.paging=!0;const e=this.seq,t=this.filter;try{const s=await R.list({decision:t==="all"?null:t,before:this.next,limit:T});if(e!==this.seq||t!==this.filter)return;this.entries=[...this.entries??[],...s.entries],this.next=s.next_before,g(`${s.entries.length} more ${s.entries.length===1?"email":"emails"} shown`)}catch(s){$(s)||f.show({message:`Couldn't load more: ${s instanceof Error?s.message:String(s)}`,variant:"error",key:"app-emails-more"})}finally{this.paging=!1}}async check(){if(!this.checking){this.checking=!0;try{const e=await m.check(),t=Y(e);f.show({message:t,variant:e.moved||e.needs_you?"ok":"info",key:"gmail-tracking-check"}),g(t),k(b.appsChanged),k(b.notificationsRefresh)}catch(e){if($(e))return;const t=`Gmail check failed: ${e instanceof Error?e.message:String(e)}`;f.show({message:t,variant:"error",key:"gmail-tracking-check"}),g(t)}finally{this.checking=!1}await this.load()}}async act(e,t,s,i,n){if(!this.busy.has(e)){this.busy=new Map(this.busy).set(e,t);try{await s(),f.show({message:i,variant:"ok",key:`app-email-${e}`}),g(i),k(b.appsChanged),k(b.notificationsRefresh)}catch(r){if($(r))return;const o=r instanceof Error?r.message:String(r);f.show({message:o,variant:"error",key:`app-email-${e}`}),g(o)}finally{const r=new Map(this.busy);r.delete(e),this.busy=r,await this.load(),await this.updateComplete,this.keepFocus(n)}}}keepFocus(e){const t=document.activeElement;if(t&&t!==document.body&&t.isConnected)return;((e==null?null:this.querySelector(`[data-testid="log-row"][data-mail="${e}"]`))?.querySelector(".acts button:not([disabled]), .acts a[href], .acts select:not([disabled])")??this.querySelector("#h-app-emails"))?.focus()}undo(e){const t=`Undone: ${e.mission??"the mission"} is back to ${y(e.from_status)||"its earlier stage"}`;this.act(`e${e.id}`,"Undoing…",()=>m.undo(`gm-${e.app_mail_id}`,{expect:e.version,entry:e.id}),t,e.app_mail_id)}kindOf(e){return this.kinds.get(e.id)??Ce(e.kind)}selected(e,t){const s=this.picks.get(e.id);if(s&&t.some(n=>n.id===s))return s;const i=e.ai?.state==="suggested"?e.ai.app_id:null;return i&&t[0]?.id===i?i:""}assign(e){const t=this.choices(e),s=this.selected(e,t);if(!s)return;const i=t.find(o=>o.id===s)?.job.replace(/^Suggested(?: \(\d+%\))?: /,"")??"the mission",n=this.kinds.get(e.id),r=n==="rejection"||n==="offer"?`${i} moved to ${y(n==="rejection"?"rejected":"offer")}`:`Added to ${i}`;this.act(e.id,"Adding…",()=>m.assign(e.id,s,n),r,w(e))}newMission(e){X({kind:"new_mission",text:e}),g(`Opening Resumes to build ${e}`)}choices(e){const t=this.missions.map(r=>({id:r.id,job:r.job})),s=Z(e,t),i=[...s,...t.filter(r=>!s.some(o=>o.id===r.id))],n=(this.searches.get(e.id)??"").trim().toLowerCase();return n?i.filter(r=>r.job.toLowerCase().includes(n)):i}renderAsk(e){const t=this.busy.get(e.id),s=t?a`<span class="spin" aria-hidden="true"></span>${t}`:null,i=e.subject||"this email",n=this.choices(e),r=this.selected(e,n),o=ee(e);return a`<input
        type="search"
        class="field-input search"
        data-testid="app-email-search"
        placeholder="Search missions"
        aria-label="Search missions for ${i}"
        .value=${this.searches.get(e.id)??""}
        ?disabled=${!!t}
        @input=${l=>this.searches=new Map(this.searches).set(e.id,l.target.value)}
      />
      <select class="field-input pick" data-testid="app-email-pick" aria-label="Mission for ${i}" ?disabled=${!!t||!n.length} @change=${l=>this.picks=new Map(this.picks).set(e.id,l.target.value)}>
        ${n.length?a`${e.ai?.state==="suggested"&&r?d:a`<option value="" ?selected=${!r}>Pick a mission</option>`}${n.map(l=>a`<option value=${l.id} ?selected=${r===l.id}>${l.job}</option>`)}`:a`<option value="">No matching missions</option>`}
      </select>
      <select class="field-input pick kind" data-testid="app-email-kind" aria-label="What ${i} is" ?disabled=${!!t} @change=${l=>this.kinds=new Map(this.kinds).set(e.id,l.target.value)}>
        ${U.map(l=>a`<option value=${l.value} ?selected=${this.kindOf(e)===l.value}>${l.label}</option>`)}
      </select>
      <button type="button" class="btn sm primary" data-testid="app-email-assign" aria-label="Add ${i} to the chosen mission" aria-busy=${t==="Adding…"?"true":"false"} ?disabled=${!!t||!r} @click=${()=>this.assign(e)}>${t==="Adding…"?s:"Add"}</button>
      ${o?a`<button type="button" class="btn sm ghost" data-testid="app-email-new-mission" aria-label="New mission: ${o}" title="Opens Resumes with the job name filled in" ?disabled=${!!t} @click=${()=>this.newMission(o)}>
            <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>New mission
          </button>`:d}
      <button type="button" class="btn sm ghost" data-testid="app-email-not-job" aria-label="Not a job email: ${i}" aria-busy=${t==="Skipping…"?"true":"false"} ?disabled=${!!t} @click=${()=>{this.act(e.id,"Skipping…",()=>m.notJob(e.id),"Marked not a job email",w(e))}}>${t==="Skipping…"?s:"Not a job email"}</button>
      <button type="button" class="btn sm ghost" data-testid="app-email-dismiss" aria-label="Ignore: ${i}" aria-busy=${t==="Dismissing…"?"true":"false"} ?disabled=${!!t} @click=${()=>{this.act(e.id,"Dismissing…",()=>m.dismiss(e.id),"Ignored; nothing changed",w(e))}}>${t==="Dismissing…"?s:"Ignore"}</button>`}renderLegacy(e){const t=this.busy.get(e.id),s=t?a`<span class="spin" aria-hidden="true"></span>${t}`:null,i=y(e.to_status),n=e.subject||"this email";return a`<button type="button" class="btn sm primary" data-testid="log-confirm" aria-label="Move ${e.job??"the mission"} to ${i} (${n})" aria-busy=${t==="Moving…"?"true":"false"} ?disabled=${!!t} @click=${()=>{this.act(e.id,"Moving…",()=>m.confirm(e.id,e.updated_ms),`${e.job??"The mission"} moved to ${i}`,w(e))}}>
        ${t==="Moving…"?s:`Move to ${i}`}
      </button>
      <button type="button" class="btn sm ghost" data-testid="app-email-dismiss" aria-label="Ignore: ${n}" aria-busy=${t==="Dismissing…"?"true":"false"} ?disabled=${!!t} @click=${()=>{this.act(e.id,"Dismissing…",()=>m.dismiss(e.id),"Ignored; nothing changed",w(e))}}>${t==="Dismissing…"?s:"Ignore"}</button>`}renderRow(e){const t=e.subject||"(no subject)",s=be(e),i=ve(e),n=we(e),r=this.busy.get(`e${e.id}`),o=e.decision==="needs_you"&&e.app_mail_id!=null?e.item??this.ov?.items.find(W=>W.id===`gm-${e.app_mail_id}`):void 0,l=o&&(o.state==="unmatched"||o.state==="suggested")?o:void 0;return a`<article class="item log-row d-${e.decision}" data-testid="log-row" data-decision=${e.decision} data-id=${e.id} data-mail=${e.app_mail_id??d}>
      <div class="line head">
        <span class="dchip d-${e.decision}" data-testid="log-decision">${_(e.decision)}</span>
        <span class="grow subj">${t}</span>
        ${n?a`<span class="ai-chip" data-testid="log-agent">${n}</span>`:d}
        <time class="muted when" datetime=${new Date(e.at_ms).toISOString()} title=${new Date(e.at_ms).toLocaleString()}>${I(e.at_ms)}</time>
      </div>
      <div class="line sub">
        <span class="grow muted"
          >${e.domain||"Gmail"}${s?a` · <span data-testid="log-move">${s}${e.mission?` · ${e.mission}`:""}</span>`:e.mission?` · ${e.mission}`:d}${i?a` · <span data-testid="log-label">${i}</span>`:d}</span
        >
      </div>
      <div class="line why">
        <hud-clamp class="grow reason" data-testid="log-reason">${e.reason}</hud-clamp>
        <hud-info-tip trigger="hover" data-testid="log-reason-tip" label="Why: ${t}" text=${ye(e)}></hud-info-tip>
      </div>
      <div class="line acts">${l?l.state==="suggested"?this.renderLegacy(l):this.renderAsk(l):d}${e.undo&&e.app_mail_id!=null?a`<button type="button" class="btn sm" data-testid="log-undo" aria-label="Undo: ${s||_(e.decision)} (${t})" aria-busy=${r?"true":"false"} ?disabled=${!!r} @click=${()=>this.undo(e)}>
              ${r?a`<span class="spin" aria-hidden="true"></span>${r}`:a`<sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Undo`}
            </button>`:d}${e.gmail_url?a`<a class="btn sm ghost" data-testid="log-gmail" href=${e.gmail_url} target="_blank" rel="noopener noreferrer" aria-label=${te(e)}
              ><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open in Gmail</a
            >`:d}${e.app_id&&!l?a`<a class="btn sm ghost" href="#/resumes/${encodeURIComponent(e.app_id)}"><sl-icon name="arrow-right" aria-hidden="true"></sl-icon>Open mission</a>`:d}</div>
    </article>`}renderFilters(){const e=this.counts,t=e?O.reduce((s,i)=>s+(e[i]??0),0):null;return a`<nav class="log-filters" aria-label="Filter the email log" data-testid="log-filters">
      ${["all",...O].map(s=>{const i=s==="all"?t:e?e[s]??0:null;return a`<a class="btn sm ghost" href=${N(s)} data-testid="log-filter" data-decision=${s} aria-current=${this.filter===s?"true":d} @click=${n=>this.pick(n,s)}
          >${s==="all"?"All":_(s)}${i==null?d:a` <span class="count">${i}</span>`}</a
        >`})}
    </nav>`}renderWaiting(){const e=this.ov?.waiting??0;if(!e)return d;const t=this.ov?.wait_cause??null;return a`<div class="agent-wait" data-testid="agent-waiting" role="status">
      <sl-icon name="hourglass-split" aria-hidden="true"></sl-icon>
      <span class="grow" data-testid="agent-waiting-text">${ke(e,t)}</span>
      ${xe(t)==="settings"?a`<a class="btn sm" data-testid="agent-waiting-settings" href=${se}><sl-icon name="gear" aria-hidden="true"></sl-icon>Open AI settings</a>`:this.checkButton("agent-waiting-check")}
    </div>`}checkButton(e){return a`<button type="button" class="btn sm" data-testid=${e} aria-busy=${this.checking?"true":"false"} ?disabled=${this.checking} @click=${()=>{this.check()}}>
      ${this.checking?a`<span class="spin" aria-hidden="true"></span>Checking…`:a`<sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Check now`}
    </button>`}renderList(){return this.error&&!this.entries?a`<hud-error
        variant="banner"
        no-dismiss
        data-testid="log-error"
        heading="Couldn't load the email log"
        message=${this.error}
        note="Check the app is still running, then press Retry."
        @hud-retry=${()=>{this.load()}}
      ></hud-error>`:this.entries?this.entries.length?a`<div class="list" data-testid="app-emails-list">${this.entries.map(e=>this.renderRow(e))}</div>
      ${this.next!=null?a`<button type="button" class="btn sm ghost log-more" data-testid="log-more" aria-busy=${this.paging?"true":"false"} ?disabled=${this.paging} @click=${()=>{this.more()}}>
            ${this.paging?a`<span class="spin" aria-hidden="true"></span>Loading…`:"Show more"}
          </button>`:d}`:this.filter==="all"?a`<hud-state class="empty-row" compact data-testid="log-empty" message="No emails read yet">
            <span slot="action">${this.checkButton("log-empty-check")}</span>
          </hud-state>`:a`<hud-state class="empty-row" compact data-testid="log-none" message="No ${_(this.filter).toLowerCase()} emails."></hud-state>`:a`<div class="log-skeleton" data-testid="log-skeleton" role="status" aria-busy="true" aria-label="Loading application emails">
        <div class="bone"></div>
        <div class="bone"></div>
        <div class="bone"></div>
      </div>`}render(){if(this.gone)return d;const e=this.ov?.unread??0;return a`<section class="panel app-emails" aria-labelledby="h-app-emails" aria-busy=${this.entries?"false":"true"} data-testid="app-emails">
      <header class="panel-head">
        <h2 class="panel-title" id="h-app-emails" tabindex="-1">
          Application emails ${e?a`<sl-badge variant="primary" pill data-testid="app-emails-unread">${e} new</sl-badge>`:d}
        </h2>
      </header>
      <p class="hint" data-testid="log-hint">
        Every email the agent read, and why.<hud-info-tip
          data-testid="log-help"
          label="About the email log"
          text="The AI agent reads every new inbox email and decides what it means for your missions. Sure, and the email names a mission: it moves the mission (Moved, with Undo). Not sure: the email needs you. Not about a job: skipped. When AI can't run, emails wait and are read on a later check. Each row says why; the tip holds the full reason. Open in Gmail opens the email in a new tab. Turn this on or off in Settings → Connections."
        ></hud-info-tip>
      </p>
      ${this.renderWaiting()} ${this.renderFilters()} ${this.renderList()}
    </section>`}};h([c()],p.prototype,"filter",2);h([c()],p.prototype,"entries",2);h([c()],p.prototype,"next",2);h([c()],p.prototype,"counts",2);h([c()],p.prototype,"ov",2);h([c()],p.prototype,"error",2);h([c()],p.prototype,"paging",2);h([c()],p.prototype,"checking",2);h([c()],p.prototype,"busy",2);h([c()],p.prototype,"picks",2);h([c()],p.prototype,"kinds",2);h([c()],p.prototype,"searches",2);h([c()],p.prototype,"missions",2);h([c()],p.prototype,"gone",2);p=h([D("hud-app-emails")],p);var Ae=Object.defineProperty,Ee=Object.getOwnPropertyDescriptor,S=(e,t,s,i)=>{for(var n=i>1?void 0:i?Ee(t,s):t,r=e.length-1,o;r>=0;r--)(o=e[r])&&(n=(i?o(t,s,n):o(n))||n);return i&&n&&Ae(t,s,n),n};let v=class extends G{constructor(){super(...arguments),this.store=new ie(this,u.state),this.off=null,this.checkBusy=new le(this,"Check inbox now"),this.sentiment=null,this.sentimentError="",this.open=new Set,this.onAppsChanged=()=>{u.refresh()},this.offSandbox=null,this.lastOpened=null,this.assistantItem=pe("inbox",()=>{const e=this.lastOpened&&this.open.has(this.lastOpened)?this.lastOpened:[...this.open].at(-1),t=e?this.store.value.data?.replies.find(i=>i.id===e):void 0;if(!t)return null;const s=this.store.value.data?.contacts.find(i=>i.id===t.contact_id)?.name??"";return{kind:"reply",id:t.id,label:s}}),this.gen=0}connectedCallback(){super.connectedCallback(),this.setAttribute("data-testid","view-inbox"),this.off=u.subscribe(),window.addEventListener("hud-applications-changed",this.onAppsChanged),this.offSandbox=B(()=>{this.gen++,this.checkBusy.clear(),this.open=new Set,this.sentiment=null,this.sentimentError="",this.loadSentiment()}),u.refresh(),this.loadSentiment()}disconnectedCallback(){super.disconnectedCallback(),this.off?.(),this.offSandbox?.(),window.removeEventListener("hud-applications-changed",this.onAppsChanged),this.assistantItem.off()}willUpdate(e){e.has("route")&&e.get("route")!==void 0&&(u.refresh(),this.loadSentiment(),this.renderRoot.querySelector("hud-app-emails")?.load())}async loadSentiment(){const e=this.gen;try{const t=await C.sentiment();if(e!==this.gen)return;this.sentiment=t,this.sentimentError=""}catch(t){if(e!==this.gen||$(t))return;this.sentimentError=t instanceof Error?t.message:"Something went wrong"}}check(){this.checkBusy.run(async e=>{const t=await C.checkInbox({signal:e}),s=me(t);f.show({message:s,variant:t.new?"ok":"info",key:"inbox-check"}),g(s),await Promise.all([u.refresh(),this.loadSentiment()]),t.new&&u.applicationsChanged(),await this.updateComplete,j("inbox:checked")})}onReply(e,t){if(t.target.closest("a"))return;const s=new Set(this.open);s.has(e.id)?s.delete(e.id):s.add(e.id),this.open=s;const i=s.has(e.id);i&&(this.lastOpened=e.id),this.assistantItem.sync(),e.seen?i&&this.updateComplete.then(()=>j("inbox:seen")):C.markSeen(e.id).then(()=>u.refresh()).then(()=>this.updateComplete).then(()=>{i&&j("inbox:seen")}).catch(()=>{})}renderReply(e){const t=this.store.value.apps.find(n=>n.id===e.app_id),s=this.open.has(e.id),i=e.sentiment;return a`<article class="item reply ${e.seen?"":"unseen"}" data-reply-id=${e.id} ?data-tutorial-result=${s} @click=${n=>this.onReply(e,n)}>
      <div class="line head">
        <sl-badge class="sent-label ${i.label}" variant=${E(i.label)} pill>${A(i.label)}</sl-badge>
        <sl-tooltip trigger="hover" content=${e.from} hoist>
          <button type="button" class="linkish toggle grow" data-tutorial="inbox-reply" aria-expanded=${s?"true":"false"} aria-controls="more-${e.id}">
            <span class="from">${e.from}</span><sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
          </button>
        </sl-tooltip>
        ${e.seen?d:a`<sl-badge variant="primary" pill data-testid="reply-new">New</sl-badge>`}
        ${ae(e,"reply")}
        <span class="muted when">${I(e.received_ms)}</span>
      </div>
      <div class="line sub">
        <span class="grow muted">${e.subject}${t?` · ${t.job}`:""}</span>
        ${t&&!e.tutorial?a`<a class="btn sm" href="#/resumes/${encodeURIComponent(t.id)}"><sl-icon name="arrow-right" aria-hidden="true"></sl-icon>Open mission</a>`:d}
      </div>
      <p class="snippet">${e.snippet}</p>
      <p class="more" id="more-${e.id}" ?hidden=${!s}>
        Sentiment cues: ${i.cues.length?i.cues.join(", "):"none"} (score ${i.score>=0?"+":""}${i.score.toFixed(2)}).
      </p>
    </article>`}renderReplies(){const e=this.store.value.data,t=e.settings,s=e.replies,i=[t.last_check_ms?`checked ${I(t.last_check_ms)}`:"not checked yet",t.last_error?`last check failed: ${t.last_error}`:""].filter(Boolean).join(" · ");return a`<section class="panel" aria-labelledby="h-replies">
      <header class="panel-head">
        <h2 class="panel-title" id="h-replies">
          Replies <span class="tag">${i}</span>
          ${e.unseen_replies?a`<sl-badge variant="primary" pill data-testid="inbox-unread">${e.unseen_replies} unread</sl-badge>`:d}
        </h2>
      </header>
      <div class="actions top">
        ${de(this.checkBusy,{testid:"inbox-check",label:"Check inbox now",busyLabel:"Checking…",variant:t.configured?"primary":"secondary",icon:"arrow-clockwise",cancellable:!0,disabled:!t.configured,title:t.configured?"Check Gmail for replies now":"Connect Gmail first (Settings → Connections)",onRun:()=>this.check()})}
        <span class="hint replies-hint" data-testid="replies-hint"
          >Only replies from your contacts are shown.<hud-info-tip
            label="About replies"
            text="Only replies from your contacts (or on threads you started) are shown. Gmail is checked every 5 minutes while the app is running."
          ></hud-info-tip
        ></span>
      </div>
      <div class="list replies" data-testid="replies">
        ${s.length?s.map(n=>this.renderReply(n)):t.configured?a`<hud-state class="empty-row" compact message="No replies yet. Replies to the emails you send show up here with their mood.">
                <a slot="action" class="btn sm" href="#outreach"><sl-icon name="send" aria-hidden="true"></sl-icon>Go to Outreach</a>
              </hud-state>`:a`<hud-state data-testid="inbox-connect" heading=${x.inbox.heading} message=${x.inbox.message}>
                <a slot="action" class="btn primary connect" href=${x.inbox.href}><sl-icon name="plug" aria-hidden="true"></sl-icon>${x.inbox.cta}</a>
              </hud-state>`}
      </div>
    </section>`}renderSentiment(){const e=this.sentiment;let t;if(!e)t=this.sentimentError?a`<hud-error variant="banner" no-dismiss heading="Couldn't load sentiment" message=${this.sentimentError} @hud-retry=${()=>{this.loadSentiment()}}></hud-error>`:a`<p class="loading" role="status"><span class="spin" aria-hidden="true"></span>Loading sentiment…</p>`;else if(!e.summary.contacted)t=a`<hud-state class="empty-row" compact message="Send a few emails to see response rate and sentiment.">
        <a slot="action" class="btn sm connect" href="#outreach"><sl-icon name="send" aria-hidden="true"></sl-icon>Go to Outreach</a>
      </hud-state>`;else{const s=e.summary,i=ue(s.net_sentiment),n=he(s.by_label,s.replied),r=n.some(o=>o.bar!=null);t=a`<dl class="kpis">
          ${M(s).map(o=>a`<div class="kpi"><dt>${o.k}</dt><dd>${o.v}</dd></div>`)}
        </dl>
        <div class="netbar" role="img" aria-label="Net sentiment ${M(s)[3].v} on a scale from -1 (negative) to +1 (positive)"><i data-pct=${i} data-var="--pos"></i></div>
        <div class="scale" aria-hidden="true"><span>negative</span><span>positive</span></div>
        <h3>By label</h3>
        ${r?a`<div class="funnel">
              ${n.map(o=>a`<sl-badge class="sent-label ${o.label}" variant=${E(o.label)} pill>${A(o.label)}</sl-badge>
                  <span class="fb" aria-hidden="true"><i class=${o.label} data-pct=${o.bar??0} data-var="--w"></i></span>
                  <span>${o.n}</span>`)}
            </div>`:a`<p class="labels" data-testid="label-text">
              ${n.map((o,l)=>a`${l?" · ":""}<span class="sent-label-text ${o.label}">${o.text}</span>`)}
            </p>`}
        <h3>Per application</h3>
        <div class="list">
          ${e.apps.map(o=>a`<div class="item">
              <div class="line">
                <span class="grow">${o.job||o.app_id}</span>
                ${o.label?a`<sl-badge class="sent-label ${o.label}" variant=${E(o.label)} pill>${A(o.label)}</sl-badge>`:a`<span class="muted">no reply yet</span>`}
              </div>
              ${o.snippet?a`<div class="muted">${o.snippet}</div>`:d}
            </div>`)}
        </div>`}return a`<section class="panel" aria-labelledby="h-sentiment">
      <header class="panel-head"><h2 class="panel-title" id="h-sentiment">Pipeline sentiment</h2></header>
      <div class="sentiment" data-testid="sentiment-summary" data-tutorial="inbox-sentiment">${t}</div>
    </section>`}updated(){for(const e of this.renderRoot.querySelectorAll("[data-pct]"))e.style.setProperty(e.dataset.var??"--w",`${e.dataset.pct}%`)}render(){return a`<div class="stage-head"><h1 tabindex="-1">Inbox</h1><hud-learn-this area="inbox"></hud-learn-this></div>
      <hud-tutorial-nudge area="inbox"></hud-tutorial-nudge>
      ${this.renderBody()}`}renderBody(){const e=this.store.value;return e.data?a`
      ${e.error?a`<hud-error class="refresh-error" variant="banner" heading="Couldn't refresh the inbox" message=${e.error.message} note="Showing what was loaded before." @hud-retry=${()=>{u.refresh()}}></hud-error>`:d}
      <div class="cols">
        <div class="col">${this.renderReplies()}<hud-app-emails></hud-app-emails></div>
        <div class="col">${this.renderSentiment()}</div>
      </div>`:e.error?a`<hud-error variant="block" heading="Couldn't load the inbox" message=${e.error.message} @hud-retry=${()=>{u.refresh()}}></hud-error>`:a`<hud-state kind="loading" heading="Loading the inbox…"></hud-state>`}};v.styles=[G.styles,ne,oe,ce,re,je,z`
      /* Replies are the reason to visit: they come first at every width, so the reading order and
         the visual order agree (polish G4, p3-2). Side by side from 961px: even columns up to
         1279px (the KPI values keep one line), then Replies get the wider track. */
      @media (min-width: 961px) {
        .cols {
          grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        }
      }
      @media (min-width: 1280px) {
        .cols {
          grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
        }
      }
      /* Phones: a label wraps instead of running out of its panel. */
      @media (max-width: 599px) {
        .btn {
          max-width: 100%;
          white-space: normal;
          text-align: center;
        }
      }
      /* Both panel headings keep one height whatever sits in them (p3-17): counts are badges. */
      .panel-head {
        min-height: var(--ctl-sm);
      }
      .panel-title {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--sp-2);
      }
      .panel-title .tag {
        color: var(--muted);
        font-weight: var(--fw-regular);
        letter-spacing: var(--track-tight);
        text-transform: none;
      }
      h2 sl-badge {
        font-weight: var(--fw-regular);
        letter-spacing: var(--track-tight);
        text-transform: none;
      }
      .replies-hint {
        flex: 1 1 24ch;
      }
      /* p3-4: the hint and the list do not touch. */
      .list.replies {
        margin-top: var(--sp-3);
        container-type: inline-size;
      }
      .kpis {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--sp-2);
        margin: 0;
      }
      .kpi {
        min-width: 0;
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      /* p3-13: a KPI never wraps; in a narrow panel the value steps down a size instead. */
      .kpi dt,
      .kpi dd {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .kpi dt {
        color: var(--muted);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      .kpi dd {
        margin: var(--sp-1) 0 0;
        font-size: var(--fs-lg);
        font-weight: var(--fw-strong);
        font-variant-numeric: tabular-nums;
      }
      .sentiment {
        container-type: inline-size;
      }
      @container (max-width: 340px) {
        .kpi dd {
          font-size: var(--fs-md);
        }
      }
      .netbar {
        position: relative;
        height: var(--sp-2);
        margin: var(--sp-4) 0 var(--sp-1);
        border-radius: var(--radius-pill);
        background: linear-gradient(90deg, rgb(var(--bad-rgb) / 0.6), var(--panel-3), rgb(var(--ok-rgb) / 0.6));
      }
      .netbar i {
        position: absolute;
        top: calc(var(--sp-1) * -1);
        left: calc(var(--pos) - 1px);
        width: 2px;
        height: var(--sp-4);
        background: var(--text);
      }
      .scale {
        display: flex;
        justify-content: space-between;
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      h3 {
        margin: var(--sp-4) 0 var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      /* Fewer than 3 replies: the labels as text, no bars (round 6 U6). */
      .labels {
        margin: 0;
      }
      .funnel {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        gap: var(--sp-2) var(--sp-3);
        align-items: center;
      }
      .funnel .sent-label {
        justify-self: center;
      }
      .fb {
        height: var(--sp-2);
        border-radius: var(--radius-pill);
        background: var(--panel-3);
        overflow: hidden;
      }
      /* p3-16: each bar in its label's tone. */
      .fb i {
        display: block;
        height: 100%;
        width: var(--w);
        background: var(--muted);
      }
      .fb i.interview,
      .fb i.positive {
        background: var(--ok);
      }
      .fb i.rejection {
        background: var(--bad);
      }
      /* p3-5: read and unread replies draw the same border box; unread colours its left edge. */
      .reply {
        border-left: 3px solid transparent;
        cursor: pointer;
        transition: background var(--dur-fast) var(--ease);
      }
      .reply:hover {
        background: var(--panel-3);
      }
      .reply.unseen {
        border-left-color: var(--accent);
      }
      /* p3-6, p3-3: the sender is the toggle, with a chevron and a hover state; a long address is
         cut with an ellipsis (the full one is in its hover tooltip; hover-only on a row, D6) and
         shown whole, wrapped, once the reply is open, for keyboard and touch (no-hidden-text
         inbox-2). */
      .reply .toggle {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-width: 0;
        font-weight: var(--fw-strong);
        text-decoration: none;
      }
      .toggle .from {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .toggle[aria-expanded='true'] .from {
        overflow: visible;
        text-align: start;
        white-space: normal;
        overflow-wrap: anywhere;
      }
      .toggle:hover .from {
        color: var(--accent);
        text-decoration: underline;
      }
      .toggle .chev {
        flex: none;
        color: var(--muted);
        transition: transform var(--dur-fast) var(--ease);
      }
      .toggle[aria-expanded='true'] .chev {
        transform: rotate(180deg);
      }
      .reply .when {
        flex: none;
        white-space: nowrap;
      }
      .snippet {
        margin: 0;
        color: var(--text);
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .more {
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* p3-3: in a narrow list the subject and Open mission stack. */
      @container (max-width: 480px) {
        /* The label, New, Tutorial and the time on the first row; the sender on its own row. */
        .reply .line.head .toggle {
          order: 1;
          flex: 1 1 100%;
        }
        .reply .line.head .when {
          margin-left: auto;
        }
        .reply .line.sub {
          flex-direction: column;
          align-items: flex-start;
        }
        .reply .line.sub .grow {
          flex: none;
          width: 100%;
        }
      }
      .loading {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      @media (prefers-reduced-motion: reduce) {
        .reply,
        .toggle .chev {
          transition: none;
        }
      }
    `];S([c()],v.prototype,"sentiment",2);S([c()],v.prototype,"sentimentError",2);S([c()],v.prototype,"open",2);v=S([D("hud-stage-inbox")],v);export{v as HudStageInbox};
