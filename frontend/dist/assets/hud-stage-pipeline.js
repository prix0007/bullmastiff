import{Q as A,q as P,r as c,i as Y,O as u,ax as ee,aO as G,aP as te,d as D,aQ as ae,c as w,V as x,N as L,aR as q,A as l,e as s,t as N,f as F,aS as H,aT as ie,U as se,n as _,b as k,ah as f,aU as S,aV as ne,aW as C,aX as re,aY as E,a0 as oe,aZ as le,a_ as de,a$ as he,a1 as I,b0 as ce,b1 as pe,b2 as ue,b3 as K,b4 as me,a7 as ge,b5 as fe,b6 as ve,b7 as be,b8 as ye}from"./app.js";import{t as we}from"./assistant-item.js";import{S as Q}from"./stage-element.js";import"./hud-clamp.js";import"./chunk.PTZ4QHVK.js";var $e=Object.defineProperty,ke=Object.getOwnPropertyDescriptor,$=(e,t,i,a)=>{for(var n=a>1?void 0:a?ke(t,i):t,o=e.length-1,r;o>=0;o--)(r=e[o])&&(n=(a?r(t,i,n):r(n))||n);return a&&n&&$e(t,i,n),n};const xe=6e4;let y=class extends Y{constructor(){super(...arguments),this.s=null,this.now=Date.now(),this.busy=!1,this.waiting=0,this.agent=0,this.timer=null,this.offSandbox=null,this.seq=0,this.reload=()=>{this.load()}}connectedCallback(){super.connectedCallback(),window.addEventListener(u.notificationsRefresh,this.reload),window.addEventListener(u.appsChanged,this.reload),this.offSandbox=ee(this.reload),this.timer=setInterval(()=>{this.now=Date.now(),document.visibilityState==="visible"&&this.getClientRects().length&&this.load()},xe),this.load()}disconnectedCallback(){super.disconnectedCallback(),window.removeEventListener(u.notificationsRefresh,this.reload),window.removeEventListener(u.appsChanged,this.reload),this.offSandbox?.(),this.timer&&clearInterval(this.timer)}async load(){const e=++this.seq;try{const t=await G.overview();if(e!==this.seq)return;this.s=t.settings,this.waiting=t.needs_you??te(t.items??[]),this.agent=t.waiting??0}catch(t){if(D(t)||e!==this.seq)return;this.s=null}this.now=Date.now()}async check(){if(!this.busy){this.busy=!0;try{const e=await G.check(),t=ae(e);w(t),x.show({message:t,variant:e.moved||e.needs_you?"ok":"info",key:"gmail-tracking-check"}),L(u.notificationsRefresh),L(u.appsChanged)}catch(e){if(D(e))return;const t=`Gmail check failed: ${e instanceof Error?e.message:String(e)}`;w(t),x.show({message:t,variant:"error",key:"gmail-tracking-check"})}finally{this.busy=!1}await this.load()}}willUpdate(){this.hidden=q(this.s,this.now).kind==="hidden"}render(){const e=q(this.busy&&this.s?{...this.s,running:!0}:this.s,this.now);if(e.kind==="hidden")return l;const t=e.rel?s`${e.text.slice(0,-e.rel.length)}<sl-tooltip content=${e.full} data-testid="gmail-sync-tip"
            ><time tabindex="0" datetime=${new Date(e.at).toISOString()} data-testid="gmail-sync-time" aria-label="${e.rel}, ${e.full}">${e.rel}</time></sl-tooltip
          >`:e.text,i=e.kind==="checking";return s`<div class="sync" role="group" aria-label="Gmail sync" data-testid="gmail-sync">
      ${e.kind==="error"?s`<sl-icon class="warn" name="exclamation-triangle" aria-hidden="true"></sl-icon>`:l}
      <span data-testid="gmail-sync-text">${t}</span>
      ${e.kind==="error"?s`<hud-info-tip data-testid="gmail-sync-error" label="Why the Gmail check failed" text="The last check failed: ${e.error}"></hud-info-tip>`:l}
      ${e.next?s`<span aria-hidden="true">·</span><span data-testid="gmail-sync-next">${e.next}</span>`:l}
      ${this.waiting?s`<a class="btn ghost sm waiting" href="#inbox-needs-you" data-testid="gmail-sync-waiting" aria-label="${this.waiting} application ${this.waiting===1?"email":"emails"} waiting for you in Inbox"
            ><sl-icon name="envelope-exclamation" aria-hidden="true"></sl-icon>${this.waiting} waiting for you</a
          >`:l}
      ${this.agent?s`<a class="btn ghost sm" href="#inbox-log-waiting" data-testid="gmail-sync-agent" aria-label="${this.agent} application ${this.agent===1?"email":"emails"} waiting for the agent in Inbox"
            ><sl-icon name="hourglass-split" aria-hidden="true"></sl-icon>${this.agent} waiting for the agent</a
          >`:l}
      ${e.kind==="off"?s`<a class="btn ghost sm" href="#settings-connections-gmail" data-testid="gmail-sync-settings" aria-label="Gmail tracking settings"><sl-icon name="gear" aria-hidden="true"></sl-icon>Settings</a>`:s`<button type="button" class="btn ghost sm" data-testid="gmail-sync-check" aria-busy=${i?"true":"false"} @click=${()=>{this.check()}}>
            <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>${i?"Checking…":"Check now"}
          </button>`}
    </div>`}};y.styles=[A,P`
      :host {
        display: inline-flex;
        min-width: 0;
      }
      :host([hidden]) {
        display: none;
      }
      .sync {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0 var(--sp-1);
        min-width: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
        line-height: var(--lh);
      }
      /* no-hidden-text pipeline-2 (D3): a long address or URL in the error tip wraps inside it. */
      hud-info-tip {
        overflow-wrap: anywhere;
      }
      .warn {
        color: var(--warn);
      }
      .waiting {
        color: var(--accent);
        font-weight: var(--fw-strong);
      }
      time {
        border-radius: var(--radius);
        text-decoration: underline dotted;
        text-underline-offset: 2px;
      }
      time:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
    `];$([c()],y.prototype,"s",2);$([c()],y.prototype,"now",2);$([c()],y.prototype,"busy",2);$([c()],y.prototype,"waiting",2);$([c()],y.prototype,"agent",2);y=$([N("hud-pipeline-sync")],y);const R={summary:e=>F("GET","/api/pipeline/mail",void 0,e),related:(e,t)=>F("GET",`/api/applications/${encodeURIComponent(e)}/related`,void 0,t)},B=e=>String(e).padStart(2,"0"),M=e=>{const t=new Date(e);return`${t.getFullYear()}-${B(t.getMonth()+1)}-${B(t.getDate())}`},Ce={interview:"Interview",proposed:"Proposed time",deadline:"Last date"},z=e=>Ce[e.kind];function U(e,t=Date.now(),i=!1){const[a,n,o]=e.split("-").map(Number),r=new Date(a,n-1,o);if(i)return r.toLocaleDateString(void 0,{weekday:"short",day:"numeric",month:"short",year:"numeric"});if(e===M(t))return"today";const h=new Date(t);return e===M(new Date(h.getFullYear(),h.getMonth(),h.getDate()+1).getTime())?"tomorrow":r.toLocaleDateString(void 0,{day:"numeric",month:"short"})}function Ee(e,t=Date.now()){return`${z(e)} ${e.approx?"about ":""}${U(e.day,t)}${e.time?`, ${e.time}`:""}`}function X(e){return`${e.approx?"about ":""}${U(e.day,0,!0)}${e.time?`, ${e.time}${e.zone?` ${e.zone}`:""}`:""}`}const Z=(e,t=Date.now())=>e.day<M(t),De=(e,t=Date.now())=>["today","tomorrow"].includes(U(e.day,t)),Se=(e,t=Date.now())=>e.find(i=>!Z(i,t)),J=e=>H(e.emails,"email"),_e=(e,t)=>`${J(e)}${e.unread?`, ${e.unread} unread`:""}, for ${t}`;function Ie(e){const t=e.report?.source?.url??"";return/^https?:\/\//i.test(t)?t:null}const O=e=>{const t=e.replace(/_/g," ");return t.charAt(0).toUpperCase()+t.slice(1)},T=e=>["interview","offer","positive"].includes(e)?"success":["rejection","failed"].includes(e)?"danger":e==="draft"?"warning":"neutral";function Oe(e){const t=a=>e.contacts.find(n=>n.id===a)?.name??"a contact";return[...e.gmail.map(a=>({key:a.id,way:"in",who:`From ${a.from_domain||"unknown sender"}`,subject:a.subject||"(no subject)",at:a.received_ms,tag:O(a.label),tone:T(a.kind),text:a.snippet,unread:!a.read,links:[...a.gmail_url?[{text:"Open in Gmail",href:a.gmail_url,external:!0}]:[],{text:"Inbox",href:"#inbox"}]})),...e.emails.map(a=>({key:a.id,way:"out",who:`To ${t(a.contact_id)}`,subject:a.subject,at:a.sent_ms??a.created_ms,tag:O(a.status),tone:T(a.status),text:a.body,unread:!1,links:[{text:"Outreach",href:ie(a.id)}]})),...e.replies.map(a=>({key:a.id,way:"in",who:`From ${t(a.contact_id)}`,subject:a.subject||"(no subject)",at:a.received_ms,tag:O(a.sentiment?.label||"reply"),tone:T(a.sentiment?.label||""),text:a.snippet,unread:!a.seen,links:[{text:"Inbox",href:"#inbox"}]}))].sort((a,n)=>n.at-a.at)}var Te=Object.defineProperty,je=Object.getOwnPropertyDescriptor,v=(e,t,i,a)=>{for(var n=a>1?void 0:a?je(t,i):t,o=e.length-1,r;o>=0;o--)(r=e[o])&&(n=(a?r(t,i,n):r(n))||n);return a&&n&&Te(t,i,n),n};const V=6;let g=class extends Y{constructor(){super(...arguments),this.app=null,this.section="top",this.busy=!1,this.moveError="",this.related={kind:"loading"},this.docs={kind:"loading"},this.to="",this.said="",this.allHistory=!1,this.ctrl=null}willUpdate(e){e.get("busy")===!0&&!this.busy&&this.app&&e.get("app")!==null&&this.moved(),!(!e.has("app")||e.get("app")?.id===this.app?.id)&&(this.ctrl?.abort(),this.to="",this.said="",this.allHistory=!1,this.app&&(this.ctrl=new AbortController,this.loadRelated(),this.loadDocs()))}updated(e){const t=e.get("app");e.has("app")&&this.app&&t?.id!==this.app.id&&this.section==="emails"&&this.focusEmails()}disconnectedCallback(){super.disconnectedCallback(),this.ctrl?.abort()}async focusEmails(){await this.renderRoot.querySelector("hud-drawer")?.updateComplete;const t=this.renderRoot.querySelector("#emails-h");t?.focus(),t?.scrollIntoView?.({block:"start"})}async closed(){await this.updateComplete,await this.renderRoot.querySelector("hud-drawer")?.updateComplete}async load(e,t){const i=this.ctrl;if(i){t({kind:"loading"});try{const a=await e(i.signal);i===this.ctrl&&t({kind:"ok",value:a})}catch(a){if(i!==this.ctrl||D(a))return;t({kind:"error",message:a instanceof Error?a.message:String(a)})}}}loadRelated(){const e=this.app.id;return this.load(t=>R.related(e,{signal:t}),t=>{this.related=t;const i=this.renderRoot.querySelector("#emails-h");t.kind==="ok"&&i&&this.renderRoot.activeElement===i&&this.updateComplete.then(()=>i.scrollIntoView?.({block:"start"}))})}loadDocs(){const e=this.app.id;return this.load(async t=>(await k.library.list({mission_id:e,kind:["cover_letter","answers","interview_prep","recommendation_letter"]},{signal:t})).items,t=>this.docs=t)}moved(){const e=this.app;if(this.moveError)return;this.to="",this.said=`Moved to ${S(e.status)?f[e.status]:e.status}.`;const t=this.ctrl;this.related.kind!=="ok"||!t||R.related(e.id,{signal:t.signal}).then(i=>{t===this.ctrl&&(this.related={kind:"ok",value:i})},()=>{})}retry(e,t){this.renderRoot.querySelector(e)?.focus(),t()}close(){this.dispatchEvent(new CustomEvent("details-close",{bubbles:!0,composed:!0}))}move(){this.busy||(this.said=this.to?"":"Choose where to move it first.",this.to&&this.dispatchEvent(new CustomEvent("details-move",{detail:{to:this.to},bubbles:!0,composed:!0})))}loaded(e,t,i,a){return e.kind==="loading"?s`<p class="muted" role="status"><span class="spin" aria-hidden="true"></span> Loading ${t}…</p>`:e.kind==="error"?s`<hud-error variant="banner" heading="Couldn't load ${t}" message=${e.message} @hud-retry=${i} @hud-dismiss=${n=>n.preventDefault()}></hud-error>`:a(e.value)}renderFacts(e){const t=ne(e),i=!t&&e.company_by==="guess"?e.company?.trim():"",a=Ie(e),n=r=>s`<time datetime=${new Date(r).toISOString()} title=${new Date(r).toLocaleString()}>${C(r)}</time>`,o=[["Company",t||(i?`${i} (guess)`:"Not known")],["Role",e.role?.trim()||"Not known"],["Status",S(e.status)?f[e.status]:e.status],["ATS match",`${Math.round(e.report?.match_pct??0)}%`],["Added",n(e.created_ms)],["Last change",n(e.updated_ms)],["Resume builds",e.builds],["Downloads",e.downloads],...a?[["Listing",s`<a href=${a} target="_blank" rel="noopener noreferrer">${new URL(a).hostname}<span class="sr"> (opens in a new tab)</span></a>`]]:[]];return s`<section aria-labelledby="facts-h"><h3 id="facts-h">Facts</h3><dl data-testid="details-facts">${o.map(([r,h])=>s`<dt>${r}</dt><dd>${h}</dd>`)}</dl></section>`}renderDate(e){const t=Z(e);return s`<li class="row ${t?"past":""}">
      <span class="line"><strong>${z(e)}</strong><time datetime=${e.time?`${e.day}T${e.time}`:e.day}>${X(e)}</time>${t?s`<span class="muted push">Past</span>`:l}</span>
      <p class="muted">“${e.quote}”</p>
    </li>`}renderEmail(e){const t=s`<sl-icon name="${e.way==="out"?"send":"envelope"}" aria-hidden="true"></sl-icon>`;return s`<li class="row ${e.unread?"unread":""}" data-testid="details-email">
      <span class="line">
        ${t}<strong>${e.subject}</strong>
        <sl-badge pill variant=${e.tone}>${e.tag}</sl-badge>${e.unread?s`<sl-badge pill variant="primary">Unread</sl-badge>`:l}
      </span>
      <span class="line muted">${e.who}<time class="push" datetime=${new Date(e.at).toISOString()} title=${new Date(e.at).toLocaleString()}>${C(e.at)}</time></span>
      ${e.text?s`<hud-clamp lines="3">${e.text}</hud-clamp>`:l}
      <span class="line">
        ${e.links.map(i=>i.external?s`<a href=${i.href} target="_blank" rel="noopener noreferrer" aria-label="${i.text}: ${e.subject} (opens in a new tab)">${i.text}</a>`:s`<a href=${i.href} aria-label="Open in ${i.text}: ${e.subject}" @click=${()=>this.close()}>Open in ${i.text}</a>`)}
      </span>
    </li>`}renderRelated(){const e=this.related,t=e.kind==="ok"?e.value:null,i=t?Oe(t):[];return s`
      ${t?.dates.length?s`<section aria-labelledby="dates-h"><h3 id="dates-h">Dates from emails</h3><ul data-testid="details-dates">${t.dates.map(a=>this.renderDate(a))}</ul>
            <p class="muted">In the email's own time zone. Check the email before you rely on one.</p></section>`:l}
      <section aria-labelledby="emails-h">
        <div class="line head"><h3 id="emails-h" tabindex="-1">Emails</h3>${i.length?s`<span class="muted" data-testid="details-count">${i.length}</span>`:l}</div>
        ${this.loaded(e,"emails",()=>this.retry("#emails-h",()=>this.loadRelated()),()=>i.length?s`<ul>${i.map(a=>this.renderEmail(a))}</ul>`:s`<p class="muted" data-testid="details-no-emails">No emails yet. Gmail and Outreach emails about this job show here.</p>`)}
      </section>
      ${t?.contacts.length?this.renderContacts(t.contacts):l}
    `}renderContacts(e){return s`<section aria-labelledby="contacts-h"><h3 id="contacts-h">Contacts</h3><ul>${e.map(t=>s`<li class="row"><span class="line"><strong>${t.name}</strong>${t.role?s`<span class="muted">${t.role}</span>`:l}
        <button type="button" class="btn ghost sm push" aria-label="Open ${t.name} in Outreach" @click=${()=>{this.close(),re({kind:"contact",id:t.id})}}>Open in Outreach</button></span><span class="muted">${t.email}</span></li>`)}</ul></section>`}renderDocs(e){return e.length?s`<ul>${e.map(t=>s`<li class="row"><span class="line"><strong>${t.title}</strong><sl-badge pill variant="neutral">${t.status_label}</sl-badge>
        ${t.source_link?s`<a class="push" href=${t.source_link} aria-label="Open ${t.title}" @click=${()=>this.close()}>Open</a>`:l}</span>
        <span class="muted">${t.kind_label} · ${C(t.updated_ms)}</span></li>`)}</ul>`:s`<p class="muted">No cover letter, answers or interview prep yet.</p>`}renderHistory(e){const t=[...e.events??[]].sort((a,n)=>n.at_ms-a.at_ms);if(!t.length)return s`<p class="muted">Nothing recorded yet.</p>`;const i=this.allHistory?t:t.slice(0,V);return s`<dl class="hist" data-testid="details-history">${i.map(a=>s`<dt><time datetime=${new Date(a.at_ms).toISOString()} title=${new Date(a.at_ms).toLocaleString()}>${C(a.at_ms)}</time></dt>
          <dd>${a.kind.charAt(0).toUpperCase()}${a.kind.slice(1)}${a.detail?`: ${a.detail}`:""}</dd>`)}</dl>
      ${t.length>V?s`<button type="button" class="btn ghost sm" aria-expanded=${this.allHistory?"true":"false"} @click=${()=>this.allHistory=!this.allHistory}>${this.allHistory?"Show fewer":`Show all ${H(t.length,"event")}`}</button>`:l}`}render(){const e=this.app;return s`<hud-drawer ?open=${!!e} .label=${e?.job??""} data-testid="pipeline-details" @hud-drawer-close=${t=>{t.stopPropagation(),this.close()}}>
      ${e?s`<div class="all">
              ${this.renderFacts(e)}
              ${this.renderRelated()}
              <section aria-labelledby="docs-h"><h3 id="docs-h" tabindex="-1">Documents</h3>${this.loaded(this.docs,"documents",()=>this.retry("#docs-h",()=>this.loadDocs()),t=>this.renderDocs(t))}</section>
              <section aria-labelledby="notes-h"><h3 id="notes-h">Notes</h3>${e.notes?.trim()?s`<p class="notes">${e.notes}</p>`:s`<p class="muted">No notes. Add them on the job in Resumes.</p>`}</section>
              <section aria-labelledby="hist-h"><h3 id="hist-h">History</h3>${this.renderHistory(e)}</section>
            </div>
            <span slot="footer" class="move">
              <label for="details-to">Move to</label>
              <select id="details-to" class="field-input" data-testid="details-to" ?disabled=${this.busy} .value=${this.to} @change=${t=>this.to=t.target.value}>
                <option value="">Choose…</option>
                ${E.map(t=>s`<option value=${t} ?disabled=${t===e.status}>${f[t]}${t===e.status?" (now)":""}</option>`)}
              </select>
              <button type="button" class="btn" data-testid="details-move" aria-disabled=${!this.to||this.busy?"true":"false"} @click=${()=>this.move()}>${this.busy?"Moving…":"Move"}</button>
              <span role="status" data-testid="details-said">${this.said}</span>
              <span role="alert" data-testid="details-move-error">${this.moveError?`Couldn't move it: ${this.moveError}`:""}</span>
            </span>
            <button slot="footer" type="button" class="btn primary" data-testid="details-open" @click=${()=>this.dispatchEvent(new CustomEvent("details-open",{bubbles:!0,composed:!0}))}>Open in Resumes</button>`:l}
    </hud-drawer>`}};g.styles=[A,se,P`
      :host {
        display: contents;
      }
      /* The shared modal as a centred dialog box instead of a panel on the right. */
      hud-drawer::part(dialog) {
        width: var(--dialog-w-lg);
        height: auto;
        max-height: 90dvh;
        margin: auto;
        border: var(--border);
        border-radius: var(--radius-lg);
      }
      hud-drawer::part(title) {
        font-size: var(--fs-lg);
        letter-spacing: normal;
        text-transform: none;
      }
      .all {
        display: grid;
        gap: var(--sp-4);
        min-width: 0;
        overflow-wrap: anywhere;
      }
      section {
        min-width: 0;
      }
      h3 {
        margin: 0 0 var(--sp-2);
        font-size: var(--fs-md);
        font-weight: var(--fw-strong);
      }
      h3:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      p {
        margin: 0;
        line-height: var(--lh);
      }
      .muted {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* One grid for every fact: the labels share a column, so the values line up. */
      dl {
        display: grid;
        grid-template-columns: repeat(2, max-content minmax(0, 1fr));
        gap: var(--sp-2) var(--sp-4);
        margin: 0;
        font-size: var(--fs-sm);
        line-height: var(--lh);
      }
      dt {
        color: var(--muted);
      }
      dd {
        margin: 0;
        min-width: 0;
        font-variant-numeric: tabular-nums;
      }
      .head h3 {
        margin: 0;
      }
      .head {
        margin-block-end: var(--sp-2);
      }
      ul + p {
        margin-block-start: var(--sp-2);
      }
      .move button[aria-disabled='true'] {
        opacity: 0.5;
        cursor: not-allowed;
      }
      ul {
        display: grid;
        gap: var(--sp-2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      li.row {
        display: grid;
        gap: var(--sp-1);
        min-width: 0;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      li.unread {
        border-inline-start: 3px solid var(--accent);
      }
      .line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
        min-width: 0;
      }
      .line > .push {
        margin-inline-start: auto;
        font-variant-numeric: tabular-nums;
      }
      .line a {
        display: inline-flex;
        align-items: center;
        min-height: var(--target-min);
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .past {
        color: var(--muted);
      }
      .notes {
        white-space: pre-wrap;
      }
      .hist {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        gap: var(--sp-1) var(--sp-4);
      }
      .move {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-inline-end: auto;
      }
      .move select {
        width: auto;
      }
      @media (max-width: 599px) {
        dl {
          grid-template-columns: max-content minmax(0, 1fr);
        }
      }
    `];v([_({attribute:!1})],g.prototype,"app",2);v([_()],g.prototype,"section",2);v([_({type:Boolean})],g.prototype,"busy",2);v([_({attribute:!1})],g.prototype,"moveError",2);v([c()],g.prototype,"related",2);v([c()],g.prototype,"docs",2);v([c()],g.prototype,"to",2);v([c()],g.prototype,"said",2);v([c()],g.prototype,"allHistory",2);g=v([N("hud-pipeline-details")],g);var Le=Object.defineProperty,Re=Object.getOwnPropertyDescriptor,m=(e,t,i,a)=>{for(var n=a>1?void 0:a?Re(t,i):t,o=e.length-1,r;o>=0;o--)(r=e[o])&&(n=(a?r(t,i,n):r(n))||n);return a&&n&&Le(t,i,n),n};const Me={generated:null,applied:"apply",interview:"interview",offer:"offer",rejected:"reject"},j={generated:"hammer",applied:"send",interview:"person-badge",offer:"award",rejected:"x-circle"},W=u.appsChanged;let p=class extends Q{constructor(){super(...arguments),this.apps=[],this.loaded=!1,this.loadError="",this.refreshError="",this.kb={mode:"idle"},this.dragId=null,this.dropTarget=null,this.pending=new Set,this.moveError=null,this.keysOpen=!1,this.mail={},this.openId=null,this.openAt="top",this.loadCtrl=null,this.selectedId=null,this.assistantItem=we("pipeline",()=>{const e=this.selectedId?this.apps.find(t=>t.id===this.selectedId):void 0;return e?{kind:"application",id:e.id,label:e.job}:null}),this.onChanged=()=>{this.load()},this.onSandbox=()=>{this.kb={mode:"idle"},this.moveError=null,this.pending=new Set,this.apps=[],this.mail={},this.openId=null,this.loaded=!1,this.load()},this.hiddenWatch=new MutationObserver(()=>{this.hidden&&(this.moveError=null)}),this.offGoto=null}connectedCallback(){super.connectedCallback(),this.hiddenWatch.observe(this,{attributes:!0,attributeFilter:["hidden"]}),window.addEventListener(u.refresh,this.onChanged),window.addEventListener(u.runFinished,this.onChanged),window.addEventListener(W,this.onChanged),window.addEventListener(u.sandbox,this.onSandbox),this.offGoto=oe(this,["application"],()=>this.loaded,async e=>!e.id||!this.cardEl(e.id)?!1:(this.cardEl(e.id)?.scrollIntoView?.({block:"center",inline:"center"}),await this.focusCard(e.id),!0)),this.load()}disconnectedCallback(){super.disconnectedCallback(),this.hiddenWatch.disconnect(),window.removeEventListener(u.refresh,this.onChanged),window.removeEventListener(u.runFinished,this.onChanged),window.removeEventListener(W,this.onChanged),window.removeEventListener(u.sandbox,this.onSandbox),this.offGoto?.(),this.loadCtrl?.abort(),this.assistantItem.off()}select(e){this.selectedId!==e&&(this.selectedId=e,this.assistantItem.sync())}updated(e){e.has("route")&&e.get("route")!==void 0&&this.load()}async load(){if(this.pending.size)return;this.loadCtrl?.abort();const e=new AbortController;this.loadCtrl=e;try{const t=await k.applications.list({signal:e.signal});if(this.loadMail(e.signal),this.pending.size)return;this.apps=t,this.loaded=!0,this.loadError="",this.refreshError="",this.selectedId&&!t.some(i=>i.id===this.selectedId)&&(this.selectedId=null),this.assistantItem.sync()}catch(t){if(D(t))return;const i=t instanceof Error?t.message:String(t);this.loaded&&this.apps.length?this.refreshError=i:(this.loaded=!1,this.refreshError="",this.loadError=i)}}async loadMail(e){try{const{missions:t}=await R.summary({signal:e});e.aborted||(this.mail=t??{})}catch{}}openDetails(e,t="top"){this.openAt=t,this.openId=e}closeDetails(){const e=this.openId;e&&(this.openId=null,this.updateComplete.then(()=>this.renderRoot.querySelector("hud-pipeline-details")?.closed()).then(()=>{!this.hidden&&!this.openId&&this.focusCard(e)}))}onCardClick(e,t){const i=e.composedPath(),a=i.slice(0,i.indexOf(e.currentTarget));this.kb.mode==="idle"&&!a.some(n=>n instanceof Element&&n.matches("button, a, sl-dropdown, sl-menu, hud-info-tip"))&&this.openDetails(t)}async move(e,t,i={}){const a=this.apps.find(h=>h.id===e);if(!a||a.status===t||this.pending.has(e))return!1;const n=S(a.status)?a.status:"generated",o=a.job;this.moveError=null,this.apps=le(this.apps,e,t),this.pending=new Set([...this.pending,e]),i.focus&&this.focusCard(e);const r=Date.now();try{const h=await k.applications.update(e,{status:t});this.apps=this.apps.map(b=>b.id===e?{...b,...h}:b);const d=i.undo?de(o,t):he(o,t);return w(d),this.updateComplete.then(()=>{i.undo?I("pipeline:undone"):I("pipeline:moved")}),i.undo?x.dismiss(`move-${e}`):x.show({message:d,variant:"ok",key:`move-${e}`,action:{label:"Undo",run:()=>{this.undo(e,n,t,r)}}}),this.loadMail(this.loadCtrl?.signal??new AbortController().signal),L(u.refresh),!0}catch(h){this.apps=this.apps.map(b=>b.id===e?a:b);const d=h instanceof Error?h.message:String(h);return this.moveError={id:e,title:o,to:t,message:d},i.focus&&this.focusCard(e),!1}finally{const h=new Set(this.pending);h.delete(e),this.pending=h}}async undo(e,t,i,a){if(!await this.move(e,t,{undo:!0}))return;const n=Me[i];if(n)try{const{events:o}=await k.feedback.list();for(const r of o)r.app_id===e&&r.kind===n&&r.at_ms>=a&&await k.feedback.undo(String(r.id))}catch(o){const r=o instanceof Error?o.message:String(o);x.show({message:`Moved back, but its ${n} feedback could not be withdrawn: ${r}`,variant:"error",key:`move-${e}`})}}retryMove(){const e=this.moveError;e&&(this.moveError=null,this.move(e.id,e.to,{focus:!0}))}async focusCard(e){await this.updateComplete,this.cardEl(e)?.focus()}cardEl(e){return this.renderRoot.querySelector(`.card[data-app-id="${CSS.escape(e)}"]`)}onCardKey(e,t){if(e.target!==e.currentTarget)return;if(this.pending.has(t.id)&&e.key===" "){e.preventDefault();return}if(e.key==="Enter"&&this.kb.mode==="idle"){e.preventDefault(),this.openDetails(t.id);return}const{state:i,effect:a}=ce(this.kb,e.key,t);switch(this.kb=i,a.kind){case"none":return;case"pickup":e.preventDefault(),w(pe(t.title,t.column)),this.updateComplete.then(()=>I("pipeline:picked"));return;case"hover":e.preventDefault(),w(`Over ${f[a.to]}`);return;case"drop":e.preventDefault(),this.move(a.id,a.to,{focus:!0});return;case"cancel":e.preventDefault(),w(`Cancelled. ${t.title} stays in ${f[t.column]}`);return;case"focus":e.preventDefault(),this.focusNeighbour(t,a.dx,a.dy);return}}focusNeighbour(e,t,i){const a=ue(K(this.apps),e,t,i);a&&this.cardEl(a.id)?.focus()}onDragStart(e,t){this.dragId=t.id,e.dataTransfer&&(e.dataTransfer.effectAllowed="move",e.dataTransfer.setData("text/plain",t.id))}onDragEnd(){this.dragId=null,this.dropTarget=null}onDragOver(e,t){this.dragId&&(e.preventDefault(),e.dataTransfer&&(e.dataTransfer.dropEffect="move"),this.dropTarget=t)}onDragLeave(e,t){const i=e.relatedTarget;i&&e.currentTarget.contains(i)||this.dropTarget===t&&(this.dropTarget=null)}onDrop(e,t){e.preventDefault();const i=this.dragId??e.dataTransfer?.getData("text/plain")??"";this.dragId=null,this.dropTarget=null,i&&this.move(i,t)}isTarget(e){return this.dropTarget===e||this.kb.mode==="carrying"&&this.kb.to===e&&this.kb.from!==e}dropHandlers(e){return{over:t=>this.onDragOver(t,e),leave:t=>this.onDragLeave(t,e),drop:t=>this.onDrop(t,e)}}renderCard(e){const t=this.kb.mode==="carrying"&&this.kb.id===e.id,i=this.pending.has(e.id),a=`card-${e.id}-t`,n=`card-${e.id}-m`,o=me(e),r=this.mail[e.id],h=r&&Se(r.dates);return s`<li
      class="card ${t?"carrying":""} ${this.dragId===e.id?"dragging":""}"
      data-app-id=${e.id}
      data-tutorial=${t?"pipeline-carried":"pipeline-card"}
      tabindex="0"
      draggable="true"
      aria-label=${o}
      aria-describedby="${n} pipeline-help"
      aria-grabbed=${t?"true":"false"}
      aria-busy=${i?"true":"false"}
      @keydown=${d=>this.onCardKey(d,e)}
      @click=${d=>this.onCardClick(d,e.id)}
      @focusin=${()=>this.select(e.id)}
      @dragstart=${d=>this.onDragStart(d,e)}
      @dragend=${()=>this.onDragEnd()}
      @blur=${d=>{t&&d.target===d.currentTarget&&(this.kb={mode:"idle"},w(`Cancelled. ${e.title} stays in ${f[e.column]}`))}}
    >
      <span class="head title" id=${a} title=${o}
        >${e.company?s`<hud-clamp class="company">${e.company}</hud-clamp> `:l}<hud-clamp class="role ${e.company?"":"solo"}" lines="2"
          >${e.role}</hud-clamp
        ></span
      >
      <span class="meta" id=${n}>
        <span class="chip" data-testid="card-ats">ATS <strong>${e.ats}%</strong></span>
        <span class="chip" data-testid="card-age" title="Last change: ${new Date(e.updatedMs).toLocaleString()}"><sl-icon name="clock" aria-hidden="true"></sl-icon>${e.age}</span>
        ${e.gmail?s`<span class="chip gmail-tag" data-testid="gmail-tag">From Gmail<hud-info-tip trigger="hover" label="Why ${e.title} moved" text=${e.gmail}></hud-info-tip></span>`:l}
        ${e.tutorial?ge("Demo application from the tutorial","card-tutorial-chip"):l}
        ${i?s`<span class="chip busy"><span class="spin" aria-hidden="true"></span>Saving…</span>`:l}
        ${h?s`<span class="chip date ${De(h)?"soon":""}" data-testid="card-date" title="${z(h)}: ${X(h)}"><sl-icon name="calendar3" aria-hidden="true"></sl-icon>${Ee(h)}</span>`:l}
      </span>
      ${r?.emails?s`<span class="meta">
            <button type="button" class="chip ${r.unread?"unread":""}" data-testid="card-emails" aria-haspopup="dialog" aria-label=${_e(r,e.title)} @click=${()=>this.openDetails(e.id,"emails")}>
              <sl-icon name="envelope" aria-hidden="true"></sl-icon>${J(r)}${r.unread?` · ${r.unread} unread`:""}
            </button>
          </span>`:l}
      <span class="acts">
        <sl-dropdown data-testid="move-to" hoist @sl-select=${d=>{const b=d.detail.item.value;S(b)&&this.move(e.id,b,{focus:!0})}}>
          <button slot="trigger" type="button" class="btn sm" data-tutorial="pipeline-move-to" aria-label="Move ${e.title} to…" ?disabled=${i}>
            Move to…<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
          </button>
          <sl-menu>
            <sl-menu-label>Move to</sl-menu-label>
            ${E.map(d=>d===e.column?s`<sl-menu-item value=${d} disabled><sl-icon slot="prefix" name=${j[d]} aria-hidden="true"></sl-icon>${f[d]}<span slot="suffix">Current</span></sl-menu-item>`:s`<sl-menu-item value=${d}><sl-icon slot="prefix" name=${j[d]} aria-hidden="true"></sl-icon>${f[d]}</sl-menu-item>`)}
          </sl-menu>
        </sl-dropdown>
        <sl-tooltip content="Details">
          <button type="button" class="btn sm ghost icon-only details" data-testid="card-details" aria-haspopup="dialog" aria-label="Details of ${e.title}" @click=${()=>this.openDetails(e.id)}>
            <sl-icon name="arrows-angle-expand" aria-hidden="true"></sl-icon>
          </button>
        </sl-tooltip>
        <sl-tooltip content="Open in Resumes">
          <button type="button" class="btn sm ghost icon-only open" data-testid="card-open" aria-label="Open ${e.title} in Resumes" @click=${()=>{this.openInResumes(e.id)}}>
            <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>
          </button>
        </sl-tooltip>
      </span>
    </li>`}async openInResumes(e){fe("resumes"),await ve(`.mcard[data-app-id="${CSS.escape(e)}"] [data-testid="open-btn"]`)}renderColumn(e,t){const i=this.dropHandlers(e),a=`col-${e}-h`;return s`<section
      class="col ${e} ${this.isTarget(e)?"target":""}"
      data-testid="col-${e}"
      aria-labelledby=${a}
      @dragover=${i.over}
      @dragenter=${i.over}
      @dragleave=${i.leave}
      @drop=${i.drop}
    >
      <h2 id=${a} tabindex="-1"><sl-icon name=${j[e]} aria-hidden="true"></sl-icon><span class="label">${f[e]}</span> ${this.countBadge(t.length,e!=="rejected")}</h2>
      ${t.length?s`<ul>${t.map(n=>this.renderCard(n))}</ul>`:s`<p class="empty" data-testid="col-empty">${be[e]}</p>`}
    </section>`}countBadge(e,t=!0){return s`<sl-badge data-testid="col-count" pill variant=${e&&t?"primary":"neutral"}>${e}</sl-badge><span class="sr"> ${e===1?"card":"cards"}</span>`}renderBody(){if(!this.loaded)return this.loadError?s`<hud-error variant="block" heading="Couldn't load your applications" message=${this.loadError} @hud-retry=${()=>{this.loadError="",this.load()}}></hud-error>`:s`<hud-state kind="loading" heading="Loading your applications…"></hud-state>`;const e=K(this.apps),t=E.reduce((a,n)=>a+e[n].length,0);if(!t)return s`<hud-state heading="No applications yet" message="Every resume you build becomes a card here. Move it along as you apply, interview and get offers.">
        <a slot="action" class="btn primary" href="#resumes"><sl-icon name="hammer" aria-hidden="true"></sl-icon>Build a resume</a>
      </hud-state>`;const i=this.apps.length-t;return s`
      <div class="board-wrap"><div class="board">${E.map(a=>this.renderColumn(a,e[a]))}</div></div>
      <p class="hint note">Each move updates the application and counts as feedback for your job ranking.</p>
      ${i?s`<p class="hint note">${H(i,"archived application")} not shown.</p>`:l}
    `}render(){const e=this.moveError,t=this.apps.find(i=>i.id===this.openId)??null;return s`<section aria-labelledby="pipeline-h1">
      <div class="stage-head"><h1 id="pipeline-h1" tabindex="-1">${ye.label}</h1><hud-learn-this area="pipeline"></hud-learn-this></div>
      <hud-tutorial-nudge area="pipeline"></hud-tutorial-nudge>
      ${this.loaded&&this.apps.some(i=>i.status!=="archived")?s`<div class="intro-row">
              <div class="intro-main">
                <p class="hint intro" id="pipeline-intro">Drag cards between columns, or use Move to… on a card.</p>
                <sl-tooltip content="Keyboard moves">
                  <button
                    type="button"
                    class="btn ghost icon-only sm"
                    data-testid="pipeline-keys"
                    aria-label="Keyboard moves"
                    aria-expanded=${this.keysOpen?"true":"false"}
                    aria-controls="pipeline-help"
                    @click=${()=>this.keysOpen=!this.keysOpen}
                  >
                    <sl-icon name="keyboard" aria-hidden="true"></sl-icon>
                  </button>
                </sl-tooltip>
              </div>
              <hud-pipeline-sync></hud-pipeline-sync>
            </div>
            <p class="hint keys-help" id="pipeline-help" ?hidden=${!this.keysOpen}>Focus a card, press Space to pick it up, the arrow keys to choose a column, then Enter to drop it (Escape cancels). Enter on a card opens its details.</p>`:l}
      ${e?s`<hud-error
            variant="banner"
            data-testid="move-error"
            retry-testid="move-retry"
            heading="Couldn't move ${e.title} to ${f[e.to]}"
            message=${e.message}
            note="It is back where it was."
            @hud-retry=${()=>this.retryMove()}
            @hud-dismiss=${()=>this.moveError=null}
          ></hud-error>`:l}
      ${this.refreshError?s`<hud-error
            variant="banner"
            data-testid="refresh-error"
            heading="Couldn't refresh the board"
            message=${this.refreshError}
            note="Showing what was loaded before."
            @hud-retry=${()=>{this.load()}}
            @hud-dismiss=${()=>this.refreshError=""}
          ></hud-error>`:l}
      ${this.renderBody()}
      <hud-pipeline-details
        .app=${t}
        .section=${this.openAt}
        .busy=${!!t&&this.pending.has(t.id)}
        .moveError=${e&&e.id===t?.id?e.message:""}
        @details-close=${()=>this.closeDetails()}
        @details-move=${i=>t&&void this.move(t.id,i.detail.to)}
        @details-open=${()=>{this.openId=null,t&&this.openInResumes(t.id)}}
      ></hud-pipeline-details>
    </section>`}};p.styles=[Q.styles,A,P`
      h2 {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        margin: 0;
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      .hint {
        color: var(--muted);
        font-size: var(--fs-sm);
        line-height: var(--lh);
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      /* The intro line, then the keyboard help behind an icon button (polish G4). */
      .intro-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
        margin: 0 0 var(--sp-4);
      }
      /* The hint and its keyboard button stay together; the hint wraps inside, never the button. */
      .intro-main {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        min-width: 0;
      }
      /* no-hidden-text pipeline-1/2 (D3): a long path, URL or address in an error banner or an info
         tip wraps inside its box (inherited into their shadow roots and the tooltip body). */
      hud-error,
      hud-info-tip {
        overflow-wrap: anywhere;
      }
      /* The Gmail sync line (pipeline-gmail-sync-status): at the row's end, wrapping under the hint. */
      hud-pipeline-sync {
        margin-inline-start: auto;
      }
      .intro {
        margin: 0;
        max-width: 90ch;
      }
      .keys-help {
        margin: calc(var(--sp-2) * -1) 0 var(--sp-4);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        max-width: 90ch;
      }
      /* p3-7: the columns of a row end on one bottom edge. pipeline-rejected-column-and-cards: five
         columns by the board's own width (the sidebar and the dock change it), else 2 (as the tutorials'
         coach placement at 1024 expects), then 1. */
      .board-wrap {
        container-type: inline-size;
      }
      .board {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--sp-3);
      }
      @container (min-width: 440px) {
        .board {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
      @container (min-width: 1000px) {
        .board {
          grid-template-columns: repeat(5, minmax(0, 1fr));
        }
      }
      .col {
        display: flex;
        flex-direction: column;
        gap: var(--sp-2);
        min-width: 0;
        min-height: 160px;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius-panel);
        background: var(--panel);
        transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
      }
      .col.target {
        border-color: var(--accent);
        border-style: dashed;
        background: rgb(var(--accent-rgb) / 0.08);
      }
      /* One column header (p3-8): icon and label left, the count badge right, one height. */
      .col h2 {
        min-height: var(--ctl-sm);
      }
      .col h2 .label {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .col h2 > sl-icon {
        flex: none;
        color: var(--muted);
        font-size: var(--icon-sm);
      }
      .col h2 sl-badge {
        letter-spacing: var(--track-tight);
      }
      /* Rejected: a column like the others, quieter (red icon, neutral count, flat muted cards). */
      .col.rejected h2 > sl-icon {
        color: var(--bad);
      }
      .col.rejected h2 .label {
        color: var(--muted);
      }
      .col.rejected .card:not(:hover, :focus-visible, .carrying) {
        background: transparent;
      }
      .col.rejected .card:not(:hover, :focus-visible, .carrying) :is(.company, .role) {
        color: var(--muted);
      }
      .col h2:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      ul {
        display: grid;
        gap: var(--sp-2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      /* A card (pipeline-rejected-column-and-cards): header, meta chips, footer. */
      .card {
        display: flex;
        flex-direction: column;
        gap: var(--sp-2);
        min-width: 0;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        cursor: grab;
        transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
      }
      /* p3-10: a card answers the pointer. */
      .card:hover {
        border-color: var(--line-2);
        background: var(--panel-3);
      }
      .card:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .card.carrying {
        border-color: var(--accent);
        box-shadow: var(--elev-2);
        cursor: grabbing;
      }
      .card.dragging {
        opacity: 0.5;
      }
      .card[aria-busy='true'] {
        opacity: 0.75;
      }
      .head {
        display: grid;
        gap: var(--sp-1);
        min-width: 0;
        line-height: var(--lh-tight);
      }
      /* no-hidden-text pipeline-3/4: hud-clamps. The company on one line (a title and a focus
         tooltip when cut), the job name on two (Show more when cut): readable by mouse, keyboard
         and touch, not only by a hover title. */
      .company {
        font-size: var(--fs-md);
        font-weight: var(--fw-strong);
      }
      .role {
        font-size: var(--fs-sm);
      }
      .role.solo {
        font-size: var(--fs-md);
        font-weight: var(--fw-strong);
      }
      .meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1);
      }
      .chip {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-height: var(--target-min);
        padding: 0 var(--sp-2);
        border-radius: var(--radius-sm);
        /* A tint, not a fill: the chip stays visible on a hovered (panel-3) card. */
        background: rgb(var(--text-rgb) / 0.06);
        color: var(--muted);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-tight);
        white-space: nowrap;
      }
      .chip strong {
        color: var(--text);
        font-weight: var(--fw-strong);
      }
      .chip > sl-icon {
        font-size: var(--fs-xs);
      }
      /* track-applications-from-gmail: the last move came from an email (evidence in the tip). */
      .chip.gmail-tag {
        padding-inline-end: 0;
        color: var(--text);
      }
      .chip.busy {
        color: var(--accent);
      }
      /* pipeline-card-details: the emails and the next date, on their own row under the facts. */
      button.chip {
        border: 0;
        color: var(--text);
        font-family: inherit;
        cursor: pointer;
      }
      button.chip:hover {
        background: rgb(var(--text-rgb) / 0.12);
      }
      button.chip:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      button.chip.unread {
        box-shadow: inset 0 0 0 1px var(--accent);
      }
      .chip.date {
        color: var(--text);
        white-space: normal;
      }
      .chip.date.soon {
        box-shadow: inset 0 0 0 1px var(--warn);
      }
      .meta .chip {
        font-variant-numeric: tabular-nums;
      }
      /* p3-1: Move to… left and Open right, on one row below a hairline. */
      .acts {
        display: flex;
        flex-wrap: nowrap;
        align-items: center;
        gap: var(--sp-1);
        padding-top: var(--sp-2);
        border-top: var(--border);
      }
      /* sl-tooltip is display: contents, so the button itself is the flex item pushed right. */
      .acts .details {
        margin-inline-start: auto;
      }
      .empty {
        margin: 0;
        padding: var(--sp-3);
        border: 1px dashed var(--line);
        border-radius: var(--radius);
        color: var(--muted);
        font-size: var(--fs-sm);
        line-height: var(--lh);
      }
      .note {
        margin: var(--sp-2) 0 0;
      }
      @media (prefers-reduced-motion: reduce) {
        .col,
        .card {
          transition: none;
        }
      }
      /* p3-1: one column on a phone; each column keeps its header and cards. */
      @media (max-width: 599px) {
        .col {
          min-height: 0;
        }
      }
    `];m([c()],p.prototype,"apps",2);m([c()],p.prototype,"loaded",2);m([c()],p.prototype,"loadError",2);m([c()],p.prototype,"refreshError",2);m([c()],p.prototype,"kb",2);m([c()],p.prototype,"dragId",2);m([c()],p.prototype,"dropTarget",2);m([c()],p.prototype,"pending",2);m([c()],p.prototype,"moveError",2);m([c()],p.prototype,"keysOpen",2);m([c()],p.prototype,"mail",2);m([c()],p.prototype,"openId",2);p=m([N("hud-stage-pipeline")],p);export{p as HudStagePipeline};
