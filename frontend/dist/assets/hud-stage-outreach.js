import{a2 as $,W as C,b9 as r,X as A,Z as q,ax as P,a0 as T,ak as S,ba as F,bb as u,c as h,a1 as y,V as _,e as n,A as d,bc as B,a9 as O,a8 as v,ay as L,Q as N,U as R,ai as z,q as M,r as b,t as G}from"./app.js";import{S as D}from"./stage-element.js";import{B as p,b as m,c as U}from"./busy-controller.js";import{o as V}from"./outreach-styles.js";import{t as H}from"./assistant-item.js";import"./hud-ai-needed.js";function W(t,e){return e&&t.some(a=>a.id===e)?e:t[0]?.id??null}function J(t){return t.role?t.company?`${t.role} · ${t.company}`:t.role:t.company||"contact"}function x(t,e){return e?t.contacts.filter(a=>a.app_id===e):[]}function k(t,e){return t.emails.filter(a=>a.contact_id===e)}function I(t,e,a){return k(t,e).find(s=>s.status!=="sent"&&s.kind===a)}function K(t){return t==="sent"?{label:"Sent",variant:"success"}:t==="failed"?{label:"Failed",variant:"danger"}:{label:"Draft",variant:"primary"}}function g(t,e=Date.now()){return t.status==="sent"?`Sent ${$(t.sent_ms,e)}`:t.status==="failed"?`Send failed: ${t.error??""}`.trim():t.polished?"Polished by Claude · not sent":"Draft · not sent"}function Q(t,e){return{lead:"Confirm: send to ",object:t?t.email:"this contact",tail:e.attach_pdf?" with resume":""}}function X(t){return t.emails.filter(e=>e.status!=="draft").sort((e,a)=>(a.sent_ms??a.created_ms)-(e.sent_ms??e.created_ms))}function Y(t){return t.due_follow_ups.map(e=>t.emails.find(a=>a.id===e)).filter(e=>!!e)}function j(t){const e=t.settings;return e.configured?{connected:!0,text:`Sending from ${e.email} · ${t.sent_today}/${e.daily_cap} sent in 24h`}:{connected:!1,text:"Gmail is not connected, so nothing can be sent yet."}}var Z=Object.defineProperty,tt=Object.getOwnPropertyDescriptor,f=(t,e,a,s)=>{for(var i=s>1?void 0:s?tt(e,a):e,o=t.length-1,l;o>=0;o--)(l=t[o])&&(i=(s?l(e,a,i):l(i))||i);return s&&i&&Z(e,a,i),i};let c=class extends D{constructor(){super(...arguments),this.store=new C(this,r.state),this.ai=new C(this,A),this.off=null,this.appId=null,this.draftId=null,this.edit={subject:"",body:"",attach_pdf:!0},this.stateText="",this.armed=!1,this.contactErrors={},this.addBusy=new p(this,"Add contact"),this.removeBusy=new p(this,"Delete contact"),this.saveBusy=new p(this,"Save draft"),this.polishBusy=new p(this,"Polish with Claude"),this.sendBusy=new p(this,"Send"),this.deleteBusy=new p(this,"Delete draft"),this.draftBusy=new Map,this.onAppsChanged=()=>{r.refresh()},this.offSandbox=null,this.assistantItem=H("outreach",()=>{const t=this.draft?this.contact(this.draft.contact_id):void 0;if(t)return{kind:"contact",id:t.id,label:t.name};const e=this.appId?this.store.value.apps.find(a=>a.id===this.appId):void 0;return e?{kind:"application",id:e.id,label:e.job}:null}),this.offGoto=null,this.keptAside=null,this.pendingEmail=null}connectedCallback(){super.connectedCallback(),q(),this.setAttribute("data-testid","view-outreach"),this.off=r.subscribe(),window.addEventListener("hud-applications-changed",this.onAppsChanged),this.offSandbox=P(t=>this.sandboxChanged(t)),this.offGoto=T(this,["contact"],()=>!!r.state.get().data,async t=>{await this.updateComplete;const e=t.id?this.renderRoot.querySelector(`[data-contact-id="${CSS.escape(t.id)}"]`):null;return e?(e.scrollIntoView?.({block:"center"}),(e.querySelector("button, a, [tabindex]")??e).focus({preventScroll:!0}),!0):!1}),r.refresh()}disconnectedCallback(){super.disconnectedCallback(),this.off?.(),this.offSandbox?.(),window.removeEventListener("hud-applications-changed",this.onAppsChanged),this.assistantItem.off(),this.offGoto?.(),S("email",null)}sandboxChanged(t){const e=["#contact-name","#contact-email","#contact-role"];t&&!this.keptAside&&(this.keptAside={appId:this.appId,draftId:this.draftId,edit:{...this.edit},fields:Object.fromEntries(e.map(s=>[s,this.q(s)?.value??""]))});const a=t?null:this.keptAside;t||(this.keptAside=null),this.closeEditor(),this.appId=null,this.contactErrors={},this.stateText="";for(const s of[this.addBusy,this.removeBusy,this.saveBusy,this.polishBusy,this.sendBusy,this.deleteBusy,...this.draftBusy.values()])s.clear();for(const s of e){const i=this.q(s);i&&(i.value="")}a&&r.refresh().then(()=>this.putBack(a))}async putBack(t){const e=this.data;if(!e)return;t.appId&&this.store.value.apps.some(s=>s.id===t.appId)&&(this.appId=t.appId);const a=t.draftId?e.emails.find(s=>s.id===t.draftId):void 0;a&&(this.appId=a.app_id,this.draftId=a.id,this.edit=t.edit,this.stateText=g(a)),await this.updateComplete;for(const[s,i]of Object.entries(t.fields)){const o=this.q(s);o&&i&&(o.value=i)}}willUpdate(t){t.has("route")&&t.get("route")!==void 0&&r.refresh(),t.has("route")&&this.route[0]==="mail"&&this.openMail(!0),t.has("route")&&(this.pendingEmail=F(this.route)?.id??this.pendingEmail);const e=this.store.value,a=W(e.apps,this.appId);a!==this.appId&&(this.appId=a)}get data(){return this.store.value.data}busyFor(t,e){let a=this.draftBusy.get(t);return a||(a=new p(this,e),this.draftBusy.set(t,a)),a}contact(t){return this.data?.contacts.find(e=>e.id===t)}get draft(){return this.draftId?this.data?.emails.find(t=>t.id===this.draftId):void 0}q(t){return this.renderRoot.querySelector(t)}addContact(){const t=this.q("#contact-name")?.value.trim()??"",e=this.q("#contact-email")?.value.trim()??"",a=this.q("#contact-role")?.value.trim()??"",s={};if(t||(s.name="Enter their name."),/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)||(s.email="Enter their email address (one you know, never a guess)."),this.contactErrors=s,Object.keys(s).length){this.updateComplete.then(()=>this.q(s.name?"#contact-name":"#contact-email")?.focus());return}const i=this.appId;i&&this.addBusy.run(async o=>{const l=await u.addContact({app_id:i,name:t,email:e,role:a},{signal:o});for(const E of["#contact-name","#contact-email","#contact-role"]){const w=this.q(E);w&&(w.value="")}await r.refresh(),h(`Added ${l.name}`),this.q("#contact-name")?.focus(),await this.updateComplete,y("outreach:contact-added")})}removeContact(t){this.removeBusy.run(async e=>{await u.removeContact(t.id,{signal:e}),this.draft?.contact_id===t.id&&this.closeEditor(),await r.refresh(),h(`Deleted ${t.name}`)})}draftFor(t,e="initial"){const a=this.data;if(!a)return;const s=I(a,t.id,e);if(s){this.openDraft(s.id,!0),this.updateComplete.then(()=>y("outreach:drafted"));return}this.busyFor(`${e}:${t.id}`,e==="initial"?`Draft email to ${t.name}`:`Draft follow-up to ${t.name}`).run(async i=>{const o=await u.draft({app_id:t.app_id,contact_id:t.id,kind:e},{signal:i});await r.refresh(),this.openDraft(o.id,!0),await this.updateComplete,y("outreach:drafted")})}openDraft(t,e=!1,a=!1){const s=this.data?.emails.find(o=>o.id===t);if(!s)return;s.app_id!==this.appId&&(this.appId=s.app_id),this.draftId=t,this.edit={subject:s.subject,body:s.body,attach_pdf:s.attach_pdf},this.armed=!1,this.stateText=g(s);for(const o of[this.saveBusy,this.polishBusy,this.sendBusy,this.deleteBusy])o.clear();const i=this.contact(s.contact_id);h(`${s.status==="sent"?"Sent email":"Draft"} to ${i?.name??"contact"} opened`),e&&this.updateComplete.then(()=>{a&&this.q('[data-testid="draft-editor"]')?.scrollIntoView?.({block:"nearest"}),this.q("#draft-subject")?.focus({preventScroll:a})})}closeEditor(){this.draftId=null,this.armed=!1}async saveNow(t){const e=this.draftId;e&&(await u.editEmail(e,{...this.edit},{signal:t}),this.stateText="Saved · not sent",await r.refresh())}save(){this.saveBusy.run(async t=>{await this.saveNow(t),h("Draft saved, not sent")})}polish(){const t=this.draftId;t&&this.polishBusy.run(async e=>{await this.saveNow(e),this.stateText="Polishing with Claude…";try{const a=await u.polish(t,{signal:e});this.edit={subject:a.subject,body:a.body,attach_pdf:a.attach_pdf},this.stateText=g(a),await r.refresh(),_.show({message:"Polished. No new numbers, links or addresses were added; review the wording before sending.",variant:"ok",key:"polish"}),await this.updateComplete,y("outreach:polished")}catch(a){throw this.stateText="Kept your draft",a}})}armSend(){this.polishBusy.busy||this.sendBusy.busy||this.deleteBusy.busy||this.saveBusy.run(async t=>{await this.saveNow(t),this.armed=!0,h("Confirm to send"),await this.updateComplete,this.q('[data-testid="draft-send-confirm"]')?.focus()})}disarm(t=!0){this.armed=!1,this.sendBusy.clear(),t&&this.updateComplete.then(()=>this.q('[data-testid="draft-send"]')?.focus())}send(){const t=this.draftId;t&&this.sendBusy.run(async e=>{this.stateText="Sending…";let a;try{a=await u.send(t,{signal:e})}catch(i){throw this.stateText=`Not sent: ${i instanceof Error?i.message:"error"}`,i}this.armed=!1,await r.refresh(),r.applicationsChanged();const s=this.draft;s&&this.openDraft(s.id),a.tutorial?(this.stateText="Sent (tutorial: nothing was sent)",h("Tutorial dry run: the demo email shows as sent. Nothing was sent.")):(this.stateText="Sent · it is in the Send log",h("Email sent. It is in the Send log.")),await this.updateComplete,y("outreach:sent")})}deleteDraft(){const t=this.draftId;t&&this.deleteBusy.run(async e=>{await u.deleteEmail(t,{signal:e}),this.closeEditor(),await r.refresh(),h("Draft deleted")})}openMail(t=!1){const e=`${location.pathname}${location.search}#settings-connections-gmail`;t?location.replace(e):location.hash="#settings-connections-gmail"}renderNotice(t){const e=j(t);return n`<div id="gmail-note" class="notice" data-testid="outreach-gmail-note" role="note">
        <sl-icon name=${e.connected?"envelope-check":"envelope-exclamation"} aria-hidden="true"></sl-icon>
        <span class="grow">${e.text}</span>
        <button type="button" class="btn sm" data-tutorial="outreach-mail-settings" title="Opens Settings → Connections" @click=${()=>this.openMail()}>
          <sl-icon name=${e.connected?"gear":"plug"} aria-hidden="true"></sl-icon>${e.connected?"Mail settings":"Connect Gmail"}
        </button>
      </div>`}renderContact(t,e){const s=k(e,t.id)[0],i=I(e,t.id,"initial"),o=this.busyFor(`initial:${t.id}`,`Draft email to ${t.name}`),l=s?this.statusBadge(s.status):d;return n`<div class="item split" data-contact-id=${t.id}>
      <div class="who">
        <span class="line"><span class="grow"><b>${t.name}</b> · ${J(t)} ${B(t,"contact")}</span>${l}</span>
        <span class="grow muted email">${t.email}</span>
      </div>
      <span class="row-acts">
        ${m(o,{testid:"draft-btn",label:i?"Open draft":"Draft email",busyLabel:"Drafting…",size:"sm",icon:"pencil",ariaLabel:`${i?"Open draft to":"Draft email to"} ${t.name}`,onRun:()=>this.draftFor(t)})}
        <hud-confirm-delete size="sm" icon-only item="contact ${t.name}" @hud-confirm=${()=>this.removeContact(t)}></hud-confirm-delete>
      </span>
    </div>`}statusBadge(t,e){const a=K(t);return n`<sl-badge class="status-badge" data-status=${t} variant=${a.variant} pill title=${e||d}>${a.label}</sl-badge>`}renderContacts(t){const e=this.store.value.apps,a=x(t,this.appId),s=this.contactErrors;return n`<section class="panel" aria-labelledby="h-contacts">
      <header class="panel-head"><h2 class="panel-title" id="h-contacts">Contacts</h2></header>
      <div class="field">
        <sl-select
          id="outreach-app"
          label="Application"
          data-testid="outreach-app"
          data-tutorial="outreach-app"
          hoist
          placeholder="Pick an application"
          title=${e.find(i=>i.id===this.appId)?.job||d}
          .value=${this.appId??""}
          @sl-change=${i=>{this.appId=i.target.value||null}}
        >
          ${e.map(i=>n`<sl-option value=${i.id}>${i.job}<span slot="suffix" class="opt-meta">${i.status}</span></sl-option>`)}
        </sl-select>
      </div>
      <div class="list rows contacts" data-testid="contacts">
        ${a.length?a.map(i=>this.renderContact(i,t)):n`<p class="empty">No contacts for this application yet. Add the people you found yourself below.</p>`}
      </div>
      ${this.removeBusy.error?n`<hud-error variant="banner" no-retry heading=${this.removeBusy.error}></hud-error>`:d}
      <form
        autocomplete="off"
        @submit=${i=>{i.preventDefault(),this.addContact()}}
      >
        <div class="row">
          <div class="field">
            <label class="field-label" for="contact-name">Name</label>
            <input
              id="contact-name"
              data-testid="contact-name"
              data-tutorial="outreach-contact-name"
              placeholder="Jane Doe"
              aria-invalid=${s.name?"true":"false"}
              aria-describedby=${s.name?"contact-name-error":d}
              @input=${()=>this.contactErrors={...this.contactErrors,name:""}}
            />
            ${s.name?n`<p class="field-error" id="contact-name-error">${s.name}</p>`:d}
          </div>
          <div class="field">
            <label class="field-label" for="contact-role">Role <span class="opt">(optional)</span></label>
            <input id="contact-role" data-testid="contact-role" placeholder="Recruiter" />
          </div>
        </div>
        <div class="field">
          <label class="field-label" for="contact-email">Email</label>
          <input
            id="contact-email"
            type="email"
            data-testid="contact-email"
            data-tutorial="outreach-contact-email"
            placeholder="jane@company.com"
            aria-invalid=${s.email?"true":"false"}
            aria-describedby=${s.email?"contact-email-error contact-hint":"contact-hint"}
            @input=${()=>this.contactErrors={...this.contactErrors,email:""}}
          />
          ${s.email?n`<p class="field-error" id="contact-email-error">${s.email}</p>`:d}
          <p class="field-help" id="contact-hint">Only people you know or found yourself. No guessing addresses.</p>
        </div>
        <div class="actions">
          ${m(this.addBusy,{testid:"contact-add",label:"Add contact",busyLabel:"Adding…",variant:a.length?"secondary":"primary",icon:"plus-lg",onRun:()=>this.addContact()})}
        </div>
        <button type="submit" hidden tabindex="-1" aria-hidden="true"></button>
      </form>
    </section>`}renderFollowUps(t){const e=Y(t);return n`<section class="panel" aria-labelledby="h-follow">
      <header class="panel-head">
        <h2 class="panel-title" id="h-follow">Follow-ups due</h2>
        <span class="tag">after ${t.settings.follow_up_days} days without a reply</span>
      </header>
      <div class="list rows" data-testid="followups" data-tutorial="outreach-followups">
        ${e.length?e.map(a=>{const s=this.contact(a.contact_id),i=this.store.value.apps.find(l=>l.id===a.app_id)?.job??a.app_id,o=this.busyFor(`follow_up:${a.contact_id}`,`Draft follow-up to ${s?.name??"contact"}`);return n`<div class="item split">
                <div class="who">
                  <span class="line"><span class="grow">${s?.name??"Unknown contact"} · ${i} ${B(a,"email")}</span><span class="muted">sent ${$(a.sent_ms)}</span></span>
                  <span class="grow muted">${a.subject}</span>
                </div>
                <span class="row-acts">${s?m(o,{testid:"followup-btn",label:"Draft follow-up",busyLabel:"Drafting…",size:"sm",icon:"reply",onRun:()=>this.draftFor(s,"follow_up")}):d}</span>
              </div>`}):n`<p class="empty">Nothing due. A follow-up is suggested ${t.settings.follow_up_days} days after a sent email gets no reply.</p>`}
      </div>
    </section>`}renderEditor(t,e){const a=this.contact(t.contact_id),s=t.status==="sent",i=e.settings;return n`<div class="editor" data-testid="draft-editor">
      <div class="field">
        <label class="field-label" for="draft-subject">Subject</label>
        <input
          id="draft-subject"
          data-testid="draft-subject"
          maxlength="200"
          .value=${this.edit.subject}
          ?disabled=${s}
          @input=${o=>{this.edit={...this.edit,subject:o.target.value},this.armed&&this.disarm(!1)}}
        />
      </div>
      <div class="field">
        <label class="field-label" for="draft-body">Message</label>
        <textarea
          id="draft-body"
          data-size="lg"
          data-testid="draft-body"
          .value=${this.edit.body}
          ?disabled=${s}
          @input=${o=>{this.edit={...this.edit,body:o.target.value},this.armed&&this.disarm(!1)}}
        ></textarea>
      </div>
      <label class="check-row">
        <input
          type="checkbox"
          class="check"
          id="draft-attach"
          data-testid="draft-attach"
          data-tutorial="outreach-attach"
          .checked=${this.edit.attach_pdf}
          ?disabled=${s}
          @change=${o=>{this.edit={...this.edit,attach_pdf:o.target.checked},this.armed&&this.disarm(!1)}}
        />
        Attach the tailored resume PDF
      </label>
      ${this.renderCopy(t,s)}
      ${s?d:n`<div class="actions draft-acts">
            ${m(this.saveBusy,{testid:"draft-save",label:"Save",busyLabel:"Saving…",icon:"floppy",onRun:()=>this.save()})}
            ${i.polish_available&&O(this.ai.value)!==!1?m(this.polishBusy,{testid:"draft-polish",label:"Polish with Claude",busyLabel:"Polishing…",icon:"stars",cancellable:!0,title:"Rewrites for clarity and warmth; rejected if it adds any fact",onRun:()=>this.polish()}):n`<hud-ai-needed class="busy" label="Polish with Claude" icon="stars" button-testid="draft-polish"></hud-ai-needed>`}
            <button
              type="button"
              class="btn primary"
              data-testid="draft-send"
              data-tutorial="outreach-send"
              ?hidden=${this.armed}
              ?disabled=${!i.configured}
              title=${i.configured?"Send this email (asks you to confirm first)":"Connect Gmail first"}
              aria-describedby="gmail-note"
              @click=${()=>this.armSend()}
            >
              <sl-icon name="send" aria-hidden="true"></sl-icon>Send…
            </button>
            <hud-confirm-delete class="push" variant="outline" data-testid="draft-delete" item="draft to ${a?.name??"contact"}" @hud-confirm=${()=>this.deleteDraft()}></hud-confirm-delete>
            ${this.armed?this.renderConfirm(t,a):d}
          </div>`}
      ${this.deleteBusy.error?n`<hud-error variant="banner" no-retry heading=${this.deleteBusy.error}></hud-error>`:d}
      <p class="state" data-testid="draft-state" role="status">${this.stateText}</p>
    </div>`}renderCopy(t,e){const a=(e?t.subject:this.edit.subject).replace(/\s+/g," ").trim()||"(no subject)",s=t.status==="sent"?"":"send";return n`<div class="actions copy-acts" role="group" aria-label="Copy">
      <hud-copy-button data-testid="email-copy" item-title=${a} draft=${s} select-target="#draft-body" .text=${e?t.body:this.edit.body}></hud-copy-button>
      <hud-copy-button
        data-testid="email-copy-subject"
        size="sm"
        label="Copy subject"
        tooltip="Copy the subject line"
        item-title=${a}
        draft=${s}
        select-target="#draft-subject"
        .text=${e?t.subject:this.edit.subject}
      ></hud-copy-button>
    </div>`}renderConfirm(t,e){return n`<div
      class="confirm-row"
      @keydown=${a=>{a.key==="Escape"&&!this.sendBusy.busy&&(a.stopPropagation(),this.disarm())}}
    >
      <span class="confirm-q">Send this email?</span>
      <span class="confirm-acts">
      <button type="button" class="btn ghost" data-testid="draft-cancel" ?disabled=${this.sendBusy.busy} @click=${()=>this.disarm()}>Cancel</button>
      ${m(this.sendBusy,{testid:"draft-send-confirm",label:U(Q(e,t)),busyLabel:"Sending…",variant:"primary",icon:"send-check",retry:!1,onRun:()=>this.send()})}
      </span>
    </div>`}renderDraftPanel(t){const e=this.draft,a=e?this.contact(e.contact_id):void 0,s=x(t,this.appId)[0],i=s?this.busyFor(`initial:${s.id}`,`Draft email to ${s.name}`):null;return n`<section class="panel" aria-labelledby="h-draft">
      <header class="panel-head">
        <h2 class="panel-title" id="h-draft">Draft ${a?n`<span class="to">to ${a.name} &lt;${a.email}&gt;${e?.kind==="follow_up"?" · follow-up":""}</span>`:d}</h2>
      </header>
      ${e?this.renderEditor(e,t):n`<div class="empty" data-testid="draft-empty">
            <p class="empty-text">
              <span class="empty-title">No draft open</span>
              <span>Add a contact, then draft an email. Drafts use your strongest matching bullets, and nothing is sent until you confirm.</span>
            </p>
            ${s&&i?n`<button type="button" class="btn primary" aria-busy=${i.busy?"true":"false"} @click=${()=>this.draftFor(s)}>
                  <sl-icon name="pencil" aria-hidden="true"></sl-icon>${i.busy?"Drafting…":`Draft email to ${s.name}`}
                </button>`:n`<button type="button" class="btn" @click=${()=>this.q("#contact-name")?.focus()}>
                  <sl-icon name="person-plus" aria-hidden="true"></sl-icon>Add a contact
                </button>`}
          </div>`}
    </section>`}renderSendLog(t){const e=X(t);return n`<section class="panel" aria-labelledby="h-sendlog">
      <header class="panel-head"><h2 class="panel-title" id="h-sendlog">Send log</h2></header>
      <div class="table-wrap" data-testid="send-log">
        ${e.length?n`<table role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">When</th>
                  <th scope="col" role="columnheader">To</th>
                  <th scope="col" role="columnheader">Subject</th>
                  <th scope="col" role="columnheader">Status</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                ${e.map(a=>{const s=this.contact(a.contact_id);return n`<tr role="row">
                    <td role="cell" class="when">${a.sent_ms?$(a.sent_ms):"—"}</td>
                    <td role="cell" class="to">${s?.email??"unknown"}</td>
                    <td role="cell" class="subject"><button type="button" class="linkish" @click=${()=>this.openDraft(a.id,!0)}>${a.subject}</button></td>
                    <td role="cell" class="status">${this.statusBadge(a.status,a.error)}</td>
                  </tr>`})}
              </tbody>
            </table>`:n`<p class="empty">Nothing sent yet.</p>`}
      </div>
    </section>`}render(){return n`<div class="stage-head"><h1 tabindex="-1">Outreach</h1><hud-learn-this area="outreach"></hud-learn-this></div>
      <hud-tutorial-nudge area="outreach"></hud-tutorial-nudge>
      ${this.renderBody()}`}renderBody(){const t=this.store.value;if(!t.data)return t.error?n`<hud-error variant="block" heading="Couldn't load outreach" message=${t.error.message} @hud-retry=${()=>{r.refresh()}}></hud-error>`:n`<hud-state kind="loading" heading="Loading outreach…"></hud-state>`;const e=t.data,a=t.error?n`<hud-error class="refresh-error" variant="banner" heading="Couldn't refresh outreach" message=${t.error.message} note="Showing what was loaded before." @hud-retry=${()=>{r.refresh()}}></hud-error>`:d;if(!t.apps.length){const s=j(e);return n`${a}
        <hud-state data-testid="outreach-empty" heading=${v.outreach.heading} message=${v.outreach.message}>
          <span slot="action" class="empty-acts">
            <a class="btn primary" href="#resumes"><sl-icon name="hammer" aria-hidden="true"></sl-icon>${v.outreach.cta}</a>
            <hud-info-tip label="About Outreach without a resume" text=${v.outreach.tip}></hud-info-tip>
          </span>
        </hud-state>
        <p id="gmail-note" class="gmail-line hint" data-testid="outreach-gmail-note">
          <sl-icon name=${s.connected?"envelope-check":"envelope-exclamation"} aria-hidden="true"></sl-icon>${s.text}
        </p>`}return n`${a}${this.renderNotice(e)}
      <div class="cols">
        <div class="col">${this.renderContacts(e)} ${this.renderFollowUps(e)}</div>
        <div class="col">${this.renderDraftPanel(e)} ${this.renderSendLog(e)}</div>
      </div>`}updated(){this.draftId&&this.data&&!this.data.emails.some(t=>t.id===this.draftId)&&this.closeEditor(),this.applyLink(),this.assistantItem.sync(),S("email",this.draftDirty?this.draftId:null)}get draftDirty(){const t=this.draft;return!!t&&t.status!=="sent"&&(t.subject!==this.edit.subject||t.body!==this.edit.body||t.attach_pdf!==this.edit.attach_pdf)}applyLink(){const t=this.pendingEmail,e=this.store.value;if(!t||!e.data)return;const a=e.data.emails.some(s=>s.id===t);!a&&(e.loading||e.error)||(this.pendingEmail=null,L("#outreach"),a?queueMicrotask(()=>this.openDraft(t,!0,!0)):_.show({message:"That email no longer exists",variant:"error",key:"deep-link"}))}};c.styles=[D.styles,N,V,R,z,M`
      :host {
        container-type: inline-size;
      }
      .col > .panel + .panel {
        margin-top: 0;
      }
      .editor {
        display: grid;
        gap: var(--sp-3);
        container-type: inline-size;
      }
      .panel-head .to {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-weight: var(--fw-regular);
        letter-spacing: var(--track-tight);
        text-transform: none;
        overflow-wrap: anywhere;
      }
      .panel-head .tag {
        flex-basis: 100%;
      }
      #mail-settings {
        margin-bottom: var(--sp-4);
      }
      .refresh-error {
        margin: 0 0 var(--sp-4);
      }
      .contacts {
        margin-top: var(--sp-3);
      }
      /* p4-11: in a narrow editor (390) Save and Polish share a row, Send spans the next one, and
         Delete sits at the right edge under it, never alone at the left. */
      @container (max-width: 440px) {
        .draft-acts {
          display: grid;
          grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        }
        .draft-acts > .busy,
        .draft-acts > .busy > .btn:first-child {
          width: 100%;
        }
        .draft-acts > .busy > .btn:first-child {
          flex: 1;
          white-space: normal;
        }
        .draft-acts > [data-testid='draft-send'],
        .draft-acts > .confirm-row {
          grid-column: 1 / -1;
        }
        .draft-acts > hud-confirm-delete {
          grid-column: 1 / -1;
          justify-self: end;
          margin-left: 0;
        }
      }
    `];f([b()],c.prototype,"appId",2);f([b()],c.prototype,"draftId",2);f([b()],c.prototype,"edit",2);f([b()],c.prototype,"stateText",2);f([b()],c.prototype,"armed",2);f([b()],c.prototype,"contactErrors",2);c=f([G("hud-stage-outreach")],c);export{c as HudStageOutreach};
