import{W as H,b9 as w,bk as g,$ as L,ax as M,ak as $,bl as U,ay as Y,V as k,bm as m,d as V,bn as E,bo as K,c as p,g as S,bp as W,a1 as y,bq as C,a5 as _,br as T,a2 as x,A as d,e as a,bs as D,bt as F,bu as Q,bv as I,bc as P,a8 as R,bw as X,bx as J,by as Z,bz as ee,bA as te,bB as G,Q as se,U as re,ai as ie,q as ae,r as h,t as ne}from"./app.js";import{S as j}from"./stage-element.js";import{B as v,b,c as O}from"./busy-controller.js";import{o as oe}from"./outreach-styles.js";var de=Object.defineProperty,le=Object.getOwnPropertyDescriptor,l=(e,t,s,r)=>{for(var i=r>1?void 0:r?le(t,s):t,n=e.length-1,c;n>=0;n--)(c=e[n])&&(i=(r?c(t,s,i):c(i))||i);return r&&i&&de(t,s,i),i};function N(e){return e.status==="approved"?"Approved.":e.status==="sent_for_review"?"Sent for review, not approved yet.":"Draft, not approved: read it, then preview the PDF."}const q={name:"",email:"",title:"",org:"",relationship:"",known_since:"",notes:""},A=[{key:"name",label:"Name",placeholder:"Alex Kim"},{key:"email",label:"Email",placeholder:"alex@company.com",type:"email"},{key:"title",label:"Their title",placeholder:"Engineering Manager"},{key:"org",label:"Organization",placeholder:"Company"},{key:"relationship",label:"How they know you",placeholder:"their report on the platform team"},{key:"known_since",label:"Known since",placeholder:"2023"}],B="general",z="General (no specific job)",ce={name:"rec-name",email:"rec-email",title:"rec-title",org:"rec-org",relationship:"rec-relationship",known_since:"rec-since",notes:"rec-notes"};let o=class extends j{constructor(){super(...arguments),this.mail=new H(this,w.state),this.off=null,this.data=null,this.bullets=[],this.apps=[],this.loadError=null,this.form={...q},this.evidence=new Set,this.editRec=null,this.recErrors={},this.selRec="",this.selApp="",this.letterId=null,this.edit={addressee:"",body:""},this.editBase=null,this.conflict=!1,this.armed=null,this.stateText="",this.previewSrc=null,this.previewed=!1,this.openGroups=new Set,this.recBusy=new v(this,"Save recommender"),this.recRemoveBusy=new v(this,"Delete recommender"),this.generateBusy=new v(this,"Draft letter"),this.saveBusy=new v(this,"Save letter"),this.renderBusy=new v(this,"Preview PDF"),this.approveBusy=new v(this,"Approve"),this.sendBusy=new v(this,"Send for review"),this.deleteBusy=new v(this,"Delete letter"),this.onAppsChanged=()=>{this.load()},this.onAssistantChanged=e=>{if(!(e.detail?.areas??[]).includes("letters"))return;const s=this.letter,r=!this.unsaved;this.load().then(()=>{const i=this.letter;!r||!i||!s||i.id!==s.id||i.body===s.body&&i.addressee===s.addressee&&i.status===s.status||(this.edit={addressee:i.addressee,body:i.body},this.armed=null,this.previewSrc=null,this.previewed=!1,this.stateText=i.status==="draft"?"Draft: changed with the assistant. Preview it, then mark it approved again once your recommender has seen it.":g(i.status))})},this.offSandbox=null,this.gen=0,this.keptAside=null,this.pendingLink=null}connectedCallback(){super.connectedCallback(),this.setAttribute("data-testid","view-letters"),this.off=w.subscribe(),window.addEventListener("hud-applications-changed",this.onAppsChanged),window.addEventListener(L,this.onAssistantChanged),this.offSandbox=M(e=>this.sandboxChanged(e)),w.state.get().data||w.refresh(),this.load()}disconnectedCallback(){super.disconnectedCallback(),this.off?.(),this.offSandbox?.(),window.removeEventListener("hud-applications-changed",this.onAppsChanged),window.removeEventListener(L,this.onAssistantChanged),$("letter",null),$("recommender",null)}updated(e){super.updated(e),this.letter&&!this.unsaved&&(this.editBase=this.letter.updated_ms),$("letter",this.unsaved?this.letterId:null),$("recommender",this.recUnsaved?this.editRec:null)}get recUnsaved(){const e=this.rec(this.editRec??void 0);if(!e)return!1;const t=this.form;return!(t.name===e.name&&t.email===e.email&&t.title===e.title&&t.org===e.org&&t.relationship===e.relationship&&t.known_since===e.known_since&&t.notes===e.notes)||this.evidence.size!==e.evidence.length||e.evidence.some(r=>!this.evidence.has(r))}sandboxChanged(e){e&&!this.keptAside&&(this.keptAside={form:{...this.form},evidence:new Set(this.evidence),editRec:this.editRec,selRec:this.selRec,selApp:this.selApp,letterId:this.letterId,edit:{...this.edit}});const t=e?null:this.keptAside;e||(this.keptAside=null),this.gen++,this.closeLetter(),this.fillForm(null),this.data=null,this.bullets=[],this.apps=[],this.selRec="",this.selApp="",this.stateText="",this.loadError=null;for(const s of[this.recBusy,this.recRemoveBusy,this.generateBusy,this.saveBusy,this.renderBusy,this.approveBusy,this.sendBusy,this.deleteBusy])s.clear();this.load().then(()=>{t&&this.putBack(t)})}putBack(e){const t=this.data;t&&(this.form=e.form,this.evidence=e.evidence,this.editRec=e.editRec&&t.recommenders.some(s=>s.id===e.editRec)?e.editRec:null,t.recommenders.some(s=>s.id===e.selRec)&&(this.selRec=e.selRec),(!e.selApp||this.apps.some(s=>s.id===e.selApp))&&(this.selApp=e.selApp),e.letterId&&t.letters.some(s=>s.id===e.letterId)&&(this.openLetter(e.letterId),this.edit=e.edit))}willUpdate(e){e.has("route")&&(this.pendingLink=U(this.route)??this.pendingLink),e.has("route")&&e.get("route")!==void 0&&this.load()}applyLink(){const e=this.pendingLink,t=this.data;if(!e||!t)return;this.pendingLink=null,Y("#letters");const s=t.letters.find(r=>r.id===e.id);if(!s){k.show({message:"That letter no longer exists",variant:"error",key:"deep-link"});return}this.openLetter(s.id,"heading"),e.approve&&s.status!=="approved"&&this.updateComplete.then(()=>this.renderRoot.querySelector('[data-testid="letter-approve"]')?.focus({preventScroll:!1}))}async load(){const e=this.gen;try{const[t,s,r]=await Promise.all([m.overview(),this.bullets.length?Promise.resolve(this.bullets):m.bullets(),m.applications()]);if(e!==this.gen)return;this.data=t,!this.bullets.length&&s.length&&(this.openGroups=this.defaultOpenGroups(s,this.evidence)),this.bullets=s,this.apps=t.demo_apps??r,this.loadError=null,t.recommenders.some(i=>i.id===this.selRec)||(this.selRec=t.recommenders[0]?.id??""),this.selApp&&!r.some(i=>i.id===this.selApp)&&(this.selApp=""),this.letterId&&!t.letters.some(i=>i.id===this.letterId)&&this.closeLetter(),this.applyLink()}catch(t){if(e!==this.gen||V(t))return;this.loadError=t instanceof Error?t:new Error(String(t))}}get letter(){return this.letterId?this.data?.letters.find(e=>e.id===this.letterId):void 0}rec(e){return e?this.data?.recommenders.find(t=>t.id===e):void 0}focusSel(e){this.updateComplete.then(()=>this.renderRoot.querySelector(e)?.focus())}fillForm(e){this.form=e?{name:e.name,email:e.email,title:e.title,org:e.org,relationship:e.relationship,known_since:e.known_since,notes:e.notes}:{...q},this.evidence=new Set(e?e.evidence:[]),this.openGroups=this.defaultOpenGroups(this.bullets,this.evidence),this.editRec=e?e.id:null,this.recErrors={},this.recBusy.clear(),e&&this.focusSel("#rec-name")}defaultOpenGroups(e,t){return new Set(E(e).filter((s,r)=>r===0||s.items.some(i=>t.has(i.id))).map(s=>s.section))}saveRec(){const e=this.form,t=K(e);this.recErrors=t;const s=Object.keys(t)[0];if(s){this.recBusy.clear(),this.focusSel(`#rec-${s}`),p(`Can't save yet: ${Object.keys(t).length} field${Object.keys(t).length===1?"":"s"} to fix.`);return}const r={...e,evidence:[...this.evidence]},i=this.editRec;this.recBusy.run(async n=>{let c;try{c=i?await m.updateRecommender(i,r,{signal:n}):await m.addRecommender(r,{signal:n})}catch(u){const f=u instanceof S&&u.status===400?W(u.message):null;if(!f)throw u;this.recErrors={[f.field]:`${f.message.charAt(0).toUpperCase()}${f.message.slice(1)}.`},this.focusSel(`#rec-${f.field}`),p(`Can't save yet: ${f.message}`);return}p(`Saved ${c.name}. Selected for the next letter.`),this.fillForm(null),await this.load(),this.selRec=c.id,await this.updateComplete,y("letters:recommender-saved")})}removeRec(e){this.recRemoveBusy.run(async t=>{await m.removeRecommender(e.id,{signal:t}),this.letter?.recommender_id===e.id&&this.closeLetter(),this.editRec===e.id&&this.fillForm(null),await this.load(),p(`Deleted ${e.name} and their letters`)})}generate(){const e=this.selRec;if(!e||!this.data)return;const t=this.selApp||null,s=C(this.data.letters,e,t);if(s){this.openLetter(s.id,"heading"),p(`Opened the existing letter for this recommender and job (no duplicate created). ${N(s)}`),this.updateComplete.then(()=>y("letters:generated"));return}this.generateBusy.run(async r=>{const i=await m.generate({recommender_id:e,app_id:t},{signal:r});await this.load(),this.openLetter(i.id,"heading"),p(`Letter drafted. ${N(i)}`),await this.updateComplete,y("letters:generated")})}openLetter(e,t="body"){const s=this.data?.letters.find(r=>r.id===e);if(s){this.letterId=e,this.edit={addressee:s.addressee,body:s.body},this.editBase=s.updated_ms,this.conflict=!1,this.armed=null,this.previewSrc=null,this.previewed=!1,this.selRec=s.recommender_id,this.selApp=s.app_id??"",_({kind:"letter",id:s.id,label:T(s,this.data?.recommenders??[],this.apps)}),this.stateText=s.status==="approved"?`Approved ${x(s.approved_ms)}`:s.status==="sent_for_review"?`Sent for review ${x(s.sent_for_review_ms)}`:"Draft";for(const r of[this.saveBusy,this.renderBusy,this.approveBusy,this.sendBusy,this.deleteBusy])r.clear();if(t==="body"){this.focusSel("#letter-body");return}this.updateComplete.then(()=>{this.renderRoot.querySelector("#letter-panel")?.scrollIntoView?.({block:"start"}),this.renderRoot.querySelector("#h-letter")?.focus({preventScroll:!0})})}}closeLetter(){this.letterId&&_(null),this.letterId=null,this.armed=null,this.previewSrc=null,this.previewed=!1}async saveNow(e){const t=this.letterId;if(!t)return;let s;try{s=await m.edit(t,{...this.edit,version:this.editBase??void 0},{signal:e})}catch(r){throw r instanceof S&&r.status===409&&(this.conflict=!0,await this.updateComplete,this.renderRoot.querySelector('[data-testid="letter-conflict"]')?.focus()),r}this.conflict=!1,this.editBase=s.updated_ms,await this.load(),this.stateText=s.status==="draft"?"Saved (draft)":"Saved"}save(){this.saveBusy.run(async e=>{try{await this.saveNow(e)}catch(t){if(this.conflict)return;throw t}p("Letter saved")})}async overwrite(){await this.load();const e=this.letter;e&&(this.editBase=e.updated_ms,this.conflict=!1,this.save())}async reloadSaved(){await this.load();const e=this.letter;e&&(this.edit={addressee:e.addressee,body:e.body},this.editBase=e.updated_ms,this.conflict=!1,this.saveBusy.clear(),this.stateText=g(e.status),p("Reloaded the saved letter; your edits were discarded."),await this.updateComplete,this.renderRoot.querySelector("#letter-body")?.focus())}renderConflict(){return this.conflict?a`<div class="conflict" role="alert" tabindex="-1" data-testid="letter-conflict">
      <p><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon> This letter changed since you opened it (in another tab or with the assistant). Your text is still here, not saved.</p>
      <div class="actions">
        <button type="button" class="btn sm warning" data-testid="letter-conflict-overwrite" @click=${()=>{this.overwrite()}}><sl-icon name="floppy" aria-hidden="true"></sl-icon>Overwrite with my text</button>
        <button type="button" class="btn sm" data-testid="letter-conflict-reload" @click=${()=>{this.reloadSaved()}}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Discard my edits and reload</button>
      </div>
    </div>`:d}async renderNow(e){const t=this.letterId;if(!t)return;this.stateText="Rendering PDF…";const s=await m.render(t,D(),{signal:e});this.previewed=!0,s.tutorial?(this.previewSrc=null,this.stateText=`${F(s.watermarked)} · tutorial: no PDF is built, the real one opens here`):(this.previewSrc=`/letters/${encodeURIComponent(t)}/pdf?v=${Date.now()}`,this.stateText=F(s.watermarked)),await this.load()}preview(){this.renderBusy.run(async e=>{await this.saveNow(e),await this.renderNow(e),p(this.stateText),await this.updateComplete,y("letters:rendered")})}arm(e){this.armed=null,this.saveBusy.run(async t=>{await this.saveNow(t),this.armed=e,p(e==="approve"?"Confirm the approval":"Confirm to send"),this.focusSel(`[data-testid="letter-${e}-confirm"]`)})}disarm(){const e=this.armed;this.armed=null,this.approveBusy.clear(),this.sendBusy.clear(),e&&this.focusSel(`[data-testid="letter-${e}"]`)}approve(){const e=this.letter;if(!e)return;const t=e.updated_ms;this.approveBusy.run(async s=>{const r=await m.approve(e.id,t,{signal:s});this.armed=null,await this.load(),r.tutorial?(k.show({message:"Tutorial dry run: the demo letter shows Approved. Nothing was approved for real.",variant:"ok",key:"letter"}),p("Tutorial dry run: the demo letter shows Approved")):(k.show({message:"Approved. The PDF is now final (no watermark)",variant:"ok",key:"letter"}),p("Letter approved")),await this.renderNow(s),await this.updateComplete,y("letters:approved")})}sendForReview(){const e=this.letter;e&&this.sendBusy.run(async t=>{const s=await m.sendForReview(e.id,D(),{signal:t});this.armed=null,await this.load(),s.tutorial?(this.stateText="Sent for review (tutorial: nothing was sent)",p("Tutorial dry run: the demo letter shows as sent for review. Nothing was sent.")):(this.stateText="Sent for review just now",k.show({message:"Draft sent for review",variant:"ok",key:"letter"}),p("Draft sent for review")),await this.updateComplete,y("letters:sent")})}deleteLetter(){const e=this.letterId;e&&this.deleteBusy.run(async t=>{await m.remove(e,{signal:t}),this.closeLetter(),await this.load(),p("Letter deleted")})}renderRecommenders(e){return a`<section class="panel p-recs" aria-labelledby="h-recs">
      <header class="panel-head"><h2 class="panel-title" id="h-recs">Recommenders</h2></header>
      <div class="list rows" data-testid="recommenders">
        ${e.recommenders.length?e.recommenders.map(t=>{const s=e.letters.filter(i=>i.recommender_id===t.id).length,r=Q(t);return a`<div class="item split" data-rec-id=${t.id}>
                <div class="who">
                  <span class="grow"><b>${t.name}</b>${I(t)?` · ${I(t)}`:""} ${P(t,"recommender")}</span>
                  <span class="grow muted">${r?a`${r} · `:d}${t.evidence.length} evidence · ${s} letter${s===1?"":"s"}</span>
                </div>
                <span class="row-acts">
                  <button type="button" class="btn sm" aria-label="Edit ${t.name}" @click=${()=>this.fillForm(t)}><sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit</button>
                  <hud-confirm-delete size="sm" icon-only item="${t.name} and their letters" @hud-confirm=${()=>this.removeRec(t)}></hud-confirm-delete>
                </span>
              </div>`}):e.letters.length?a`<p class="empty">No recommenders yet. Add someone who saw your work first-hand with the Add recommender form.</p>`:a`<hud-state data-testid="letters-empty" heading=${R.letters.heading} message=${R.letters.message}>
                <button slot="action" type="button" class="btn" @click=${()=>this.renderRoot.querySelector("#rec-name")?.focus()}>
                  <sl-icon name="person-plus" aria-hidden="true"></sl-icon>${R.letters.cta}
                </button>
              </hud-state>`}
      </div>
      ${this.recRemoveBusy.error?a`<hud-error variant="banner" no-retry heading=${this.recRemoveBusy.error}></hud-error>`:d}
    </section>`}renderField(e){const t=this.recErrors[e.key];return a`<div class="field">
      <label class="field-label" for="rec-${e.key}">${e.label} <span class="req" aria-hidden="true">*</span></label>
      <input
        id="rec-${e.key}"
        data-testid=${ce[e.key]}
        data-tutorial="letters-rec-${e.key}"
        type=${e.type??"text"}
        placeholder=${e.placeholder}
        .value=${this.form[e.key]}
        aria-required="true"
        aria-invalid=${t?"true":"false"}
        aria-describedby=${t?`rec-${e.key}-error`:d}
        @input=${s=>{this.form={...this.form,[e.key]:s.target.value},t&&(this.recErrors={...this.recErrors,[e.key]:""})}}
      />
      ${t?a`<p class="field-error" id="rec-${e.key}-error">${t}</p>`:d}
    </div>`}renderRecForm(e){const t=this.rec(this.editRec??void 0),s=!e.recommenders.length||!!t;return a`<section class="panel p-recform" aria-labelledby="h-recform">
      <header class="panel-head"><h2 class="panel-title" id="h-recform">${t?`Edit ${t.name}`:"Add recommender"}</h2></header>
      <p class="hint" id="rec-required-hint"><span class="req" aria-hidden="true">*</span> Required. The server needs every field except your notes.</p>
      <form
        autocomplete="off"
        novalidate
        @submit=${r=>{r.preventDefault(),this.saveRec()}}
      >
        <div class="row">${A.slice(0,2).map(r=>this.renderField(r))}</div>
        <div class="row">${A.slice(2,4).map(r=>this.renderField(r))}</div>
        <div class="row">${A.slice(4,6).map(r=>this.renderField(r))}</div>
        <div class="field">
          <label class="field-label" for="rec-notes">Your notes <span class="opt">(optional)</span></label>
          <textarea
            id="rec-notes"
            data-size="sm"
            data-testid="rec-notes"
            .value=${this.form.notes}
            aria-invalid=${this.recErrors.notes?"true":"false"}
            aria-describedby=${this.recErrors.notes?"rec-notes-error rec-notes-help":"rec-notes-help"}
            @input=${r=>{this.form={...this.form,notes:r.target.value},this.recErrors.notes&&(this.recErrors={...this.recErrors,notes:""})}}
          ></textarea>
          ${this.recErrors.notes?a`<p class="field-error" id="rec-notes-error">${this.recErrors.notes}</p>`:d}
          <p class="field-help" id="rec-notes-help">True things they saw; used verbatim.</p>
        </div>
        <fieldset>
          <legend>Work they witnessed first-hand</legend>
          <div class="evidence" data-testid="evidence">
            ${E(this.bullets).map(r=>{const i=r.items.filter(n=>this.evidence.has(n.id)).length;return a`<details
                class="disclosure"
                .open=${this.openGroups.has(r.section)}
                @toggle=${n=>{const c=n.target.open;if(c===this.openGroups.has(r.section))return;const u=new Set(this.openGroups);c?u.add(r.section):u.delete(r.section),this.openGroups=u}}
              >
                <summary>${r.section}<span class="count">${i} of ${r.items.length}</span></summary>
                <div class="items">
                  ${r.items.map(n=>a`<label class="check-row">
                      <input
                        type="checkbox"
                        class="check"
                        data-tutorial=${n.id===this.bullets[0]?.id?"rec-evidence":d}
                        .value=${n.id}
                        .checked=${this.evidence.has(n.id)}
                        @change=${c=>{const u=new Set(this.evidence);c.target.checked?u.add(n.id):u.delete(n.id),this.evidence=u}}
                      />
                      <span>${n.text}</span>
                    </label>`)}
                </div>
              </details>`})}
          </div>
        </fieldset>
        <div class="actions">
          ${b(this.recBusy,{testid:"rec-save",label:t?"Save changes":"Save recommender",busyLabel:"Saving…",variant:s?"primary":"secondary",icon:"person-plus",onRun:()=>this.saveRec()})}
          ${t?a`<button type="button" class="btn ghost" data-testid="rec-cancel" @click=${()=>this.fillForm(null)}>Cancel edit</button>`:d}
        </div>
        <button type="submit" hidden tabindex="-1" aria-hidden="true"></button>
      </form>
    </section>`}renderConfirm(){const e=this.letter,t=this.rec(e.recommender_id),s=this.armed==="approve";return a`<div
      class="confirm-row"
      @keydown=${r=>{r.key==="Escape"&&!this.approveBusy.busy&&!this.sendBusy.busy&&(r.stopPropagation(),this.disarm())}}
    >
      <span class="confirm-q">${s?"Approve this exact text?":"Send the draft for review?"}</span>
      <span class="confirm-acts">
      <button type="button" class="btn ghost" data-testid="letter-cancel" ?disabled=${this.approveBusy.busy||this.sendBusy.busy} @click=${()=>this.disarm()}>Cancel</button>
      ${s?b(this.approveBusy,{testid:"letter-approve-confirm",label:O(X(t)),busyLabel:"Approving…",variant:"success solid",icon:"patch-check",retry:!1,onRun:()=>this.approve()}):b(this.sendBusy,{testid:"letter-send-confirm",label:O(J(t)),busyLabel:"Sending…",variant:"primary",icon:"send-check",retry:!1,onRun:()=>this.sendForReview()})}
      </span>
    </div>`}get unsaved(){const e=this.letter;return!!e&&(this.edit.body!==e.body||this.edit.addressee!==e.addressee)}renderEditor(e){const t=this.rec(e.recommender_id),r=!!this.mail.value.data?.settings?.configured,i=Z({status:e.status,previewed:this.previewed,canSend:r}),n=c=>!this.armed&&c===i?"primary":"";return a`<div class="editor">
      <div class="field">
        <label class="field-label" for="letter-addressee">Addressee</label>
        <input
          id="letter-addressee"
          data-testid="letter-addressee"
          maxlength="200"
          .value=${this.edit.addressee}
          @input=${c=>{this.edit={...this.edit,addressee:c.target.value},this.armed=null}}
        />
      </div>
      <div class="field">
        <label class="field-label" for="letter-body">Letter</label>
        <textarea
          id="letter-body"
          data-size="lg"
          data-testid="letter-body"
          data-tutorial="letters-body"
          .value=${this.edit.body}
          @input=${c=>{this.edit={...this.edit,body:c.target.value},this.armed=null}}
        ></textarea>
      </div>
      ${this.renderConflict()}
      <div class="actions">
        ${b(this.saveBusy,{testid:"letter-save",label:"Save",busyLabel:"Saving…",icon:"floppy",onRun:()=>this.save()})}
        ${b(this.renderBusy,{testid:"letter-render",label:"Preview PDF",busyLabel:"Rendering…",icon:"file-earmark-pdf",variant:n("render")?"primary":"secondary",cancellable:!0,onRun:()=>this.preview()})}
        <hud-copy-button
          data-testid="letter-copy"
          item-title="Recommendation from ${t?.name||"the recommender"}"
          draft=${e.status==="approved"?"":"approval"}
          suffix=${this.edit.body!==e.body?ee.unsavedSuffix:""}
          select-target="#letter-body"
          .text=${this.edit.body}
        ></hud-copy-button>
        ${this.previewSrc?a`<a class="btn ${n("download")}" data-testid="letter-download" href=${this.previewSrc} target="_blank" rel="noopener"><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open PDF</a>`:d}
      </div>
      <div class="actions">
        ${e.status==="approved"?d:a`<button type="button" class="btn ${n("approve")}" data-testid="letter-approve" data-tutorial="letters-approve" ?hidden=${this.armed==="approve"} @click=${()=>this.arm("approve")}>
              <sl-icon name="patch-check" aria-hidden="true"></sl-icon>Mark approved…
            </button>`}
        <button
          type="button"
          class="btn ${n("send")}"
          data-testid="letter-send"
          data-tutorial="letters-send"
          ?hidden=${this.armed==="send"}
          aria-disabled=${r?"false":"true"}
          aria-describedby=${r?d:"letter-send-help"}
          title=${r?`Email a DRAFT copy to ${t?.email??"the recommender"} for review (asks you to confirm first)`:"Connect Gmail first (Settings → Connections)"}
          @click=${()=>r&&this.arm("send")}
        >
          <sl-icon name="send" aria-hidden="true"></sl-icon>Send for review…
        </button>
        <hud-confirm-delete class="push" variant="outline" data-testid="letter-delete" item="letter for ${t?.name??"recommender"}" @hud-confirm=${()=>this.deleteLetter()}></hud-confirm-delete>
        ${this.armed?this.renderConfirm():d}
        ${r?d:a`<p class="send-help" id="letter-send-help" data-testid="letter-send-help">
              Connect Gmail first to send a draft for review: <a href="#settings-connections-gmail">Settings → Connections</a>.
            </p>`}
      </div>
      ${this.deleteBusy.error?a`<hud-error variant="banner" no-retry heading=${this.deleteBusy.error}></hud-error>`:d}
      <p class="state" data-testid="letter-state" role="status">${this.stateText}</p>
      <iframe class="preview" data-testid="letter-preview" title="Letter PDF preview" src=${this.previewSrc?`${this.previewSrc}#view=FitH&navpanes=0`:"about:blank"} ?hidden=${!this.previewSrc}></iframe>
    </div>`}renderLetterPanel(e){const t=this.letter,s=this.selRec?C(e.letters,this.selRec,this.selApp||null):void 0,r=te({hasRecommenders:e.recommenders.length>0,existing:s,editorOpen:!!t});return a`<section class="panel p-letter" id="letter-panel" aria-labelledby="h-letter">
      <header class="panel-head">
        <h2 class="panel-title" id="h-letter" tabindex="-1">Letter ${t?a`<sl-badge class="status-badge" data-testid="letter-status" variant=${G(t.status)} pill>${g(t.status)}</sl-badge>`:d}</h2>
      </header>
      <div class="row">
        <div class="field">
          <sl-select
            id="letter-rec"
            label="Recommender"
            data-testid="letter-rec"
            hoist
            placeholder="Add a recommender first"
            title=${this.rec(this.selRec)?.name||d}
            ?disabled=${!e.recommenders.length}
            .value=${this.selRec}
            @sl-change=${i=>this.selRec=i.target.value}
          >
            ${e.recommenders.map(i=>a`<sl-option value=${i.id}>${i.name}${i.org.trim()?a`<span slot="suffix" class="opt-meta">${i.org}</span>`:d}</sl-option>`)}
          </sl-select>
        </div>
        <div class="field">
          <sl-select
            id="letter-app"
            label="For"
            data-testid="letter-app"
            hoist
            title=${(this.selApp?this.apps.find(i=>i.id===this.selApp)?.job:z)||d}
            .value=${this.selApp||B}
            @sl-change=${i=>{const n=i.target.value;this.selApp=n===B?"":n}}
          >
            <sl-option value=${B}>${z}</sl-option>
            ${this.apps.map(i=>a`<sl-option value=${i.id}>${i.job}<span slot="suffix" class="opt-meta">${i.status}</span></sl-option>`)}
          </sl-select>
        </div>
      </div>
      <div class="actions">
        ${b(this.generateBusy,{testid:"letter-generate",label:r.label,busyLabel:"Drafting…",variant:r.primary?"primary":"secondary",icon:r.label==="Open draft"?"pencil-square":"pencil",disabled:r.disabled,title:r.title,onRun:()=>this.generate()})}
      </div>
      ${t?this.renderEditor(t):d}
    </section>`}renderLetters(e){return a`<section class="panel p-letters" aria-labelledby="h-letters">
      <header class="panel-head"><h2 class="panel-title" id="h-letters">All letters</h2></header>
      <div class="list" data-testid="letters-list">
        ${e.letters.length?e.letters.map(t=>a`<button type="button" class="item letter-item" data-letter-id=${t.id} aria-current=${t.id===this.letterId?"true":"false"} @click=${()=>this.openLetter(t.id)}>
                <span class="line"
                  ><span class="grow">${T(t,e.recommenders,this.apps)} ${P(t,"letter")}</span
                  ><sl-badge class="status-badge" variant=${G(t.status)} pill>${g(t.status)}</sl-badge></span
                >
                <span class="muted">updated ${x(t.updated_ms)}${t.polished?" · polished":""}</span>
              </button>`):a`<p class="empty">No letters yet. Pick a recommender and press Draft letter.</p>`}
      </div>
    </section>`}render(){return a`<div class="stage-head"><h1 tabindex="-1">Letters</h1><hud-learn-this area="letters"></hud-learn-this></div>
      <hud-tutorial-nudge area="letters"></hud-tutorial-nudge>
      ${this.renderBody()}`}renderBody(){const e=this.data;if(!e){if(this.loadError){const t=this.loadError instanceof S&&this.loadError.status===404?"Letters are not enabled on this server.":this.loadError.message;return a`<hud-error variant="block" heading="Couldn't load letters" message=${t} @hud-retry=${()=>{this.load()}}></hud-error>`}return a`<hud-state kind="loading" heading="Loading letters…"></hud-state>`}return a`
      <p class="hint intro">
        Letters are drafts for your recommender to edit and sign.<hud-info-tip
          label="About letters"
          text="Letters are drafts for your recommender to edit and sign. PDFs say DRAFT until you confirm they approved the exact text. Signatures are never generated, and every sentence comes from your profile and their notes."
        ></hud-info-tip>
      </p>
      ${this.loadError?a`<hud-error class="refresh-error" variant="banner" heading="Couldn't refresh letters" message=${this.loadError.message} note="Showing what was loaded before." @hud-retry=${()=>{this.load()}}></hud-error>`:d}
      <div class="cols">
        <div class="col">${this.renderRecommenders(e)} ${this.renderRecForm(e)}</div>
        <div class="col">${this.renderLetterPanel(e)} ${this.renderLetters(e)}</div>
      </div>`}};o.styles=[j.styles,se,oe,re,ie,ae`
      /* harden-assistant H9: a save that found the letter changed elsewhere. */
      .conflict {
        margin: var(--sp-2) 0;
        padding: var(--sp-2) var(--sp-3);
        border-left: 3px solid var(--warn);
        border-radius: var(--radius-sm);
        background: rgb(var(--warn-rgb) / 0.12);
      }
      .conflict p {
        margin: 0 0 var(--sp-2);
      }
      .conflict sl-icon {
        color: var(--warn);
      }
      /* Two columns only when each has room: below a 1180px stage the form and the letter stack
         (audit round 4, S15: at 1024 the recommender card wrapped 2-3 words per line). Stacked, the
         panels read in task order (polish G5, p4-6): Recommenders, Letter, All letters, then the
         Add recommender form. */
      :host {
        container-type: inline-size;
      }
      .col > .panel + .panel {
        margin-top: 0;
      }
      @container (max-width: 1180px) {
        .cols {
          grid-template-columns: minmax(0, 1fr);
        }
        .col {
          display: contents;
        }
        .p-recs {
          order: 1;
        }
        .p-letter {
          order: 2;
        }
        .p-letters {
          order: 3;
        }
        .p-recform {
          order: 4;
        }
      }
      .intro {
        margin: 0 0 var(--sp-4);
        max-width: 90ch;
      }
      .evidence {
        display: grid;
        gap: var(--sp-2);
        max-height: calc(var(--sp-12) * 6);
        overflow: auto;
        padding: var(--sp-2) var(--sp-3);
        border: 1px solid var(--line-2);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .evidence summary {
        font-size: var(--fs-sm);
      }
      .evidence summary .count {
        margin-left: auto;
        color: var(--muted);
        font-weight: var(--fw-regular);
        font-variant-numeric: tabular-nums;
      }
      .evidence .items {
        display: grid;
        gap: var(--sp-1);
        padding-left: var(--sp-5);
      }
      .evidence .check-row {
        align-items: flex-start;
        min-height: 0;
        padding-block: var(--sp-1);
        font-size: var(--fs-sm);
      }
      .evidence .check-row input {
        margin-top: calc(var(--sp-1) / 2);
      }
      .editor {
        display: grid;
        /* A child's min-content (a long unbroken name in a confirm) never widens the editor (no-hidden-text). */
        grid-template-columns: minmax(0, 1fr);
        gap: var(--sp-3);
        margin-top: var(--sp-4);
        padding-top: var(--sp-4);
        border-top: var(--border);
      }
      .preview {
        width: 100%;
        height: calc(var(--sp-12) * 14);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .send-help {
        margin: 0;
        flex-basis: 100%;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .opt-meta {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* p4-12: hover is a faint tint; the open letter is an accent border, an inset bar and a tint. */
      .letter-item {
        width: 100%;
        text-align: left;
        cursor: pointer;
        color: var(--text);
        font: inherit;
      }
      .letter-item:hover {
        border-color: var(--line-2);
        background: var(--panel-3);
      }
      .letter-item[aria-current='true'] {
        border-color: var(--accent);
        background: rgb(var(--accent-rgb) / 0.08);
        box-shadow: inset 3px 0 0 var(--accent);
      }
      .letter-item:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      @container (max-width: 1180px) {
        .p-letters {
          order: 4;
        }
        .p-recform {
          order: 5;
        }
      }
    `];l([h()],o.prototype,"data",2);l([h()],o.prototype,"bullets",2);l([h()],o.prototype,"apps",2);l([h()],o.prototype,"loadError",2);l([h()],o.prototype,"form",2);l([h()],o.prototype,"evidence",2);l([h()],o.prototype,"editRec",2);l([h()],o.prototype,"recErrors",2);l([h()],o.prototype,"selRec",2);l([h()],o.prototype,"selApp",2);l([h()],o.prototype,"letterId",2);l([h()],o.prototype,"edit",2);l([h()],o.prototype,"conflict",2);l([h()],o.prototype,"armed",2);l([h()],o.prototype,"stateText",2);l([h()],o.prototype,"previewSrc",2);l([h()],o.prototype,"previewed",2);l([h()],o.prototype,"openGroups",2);o=l([ne("hud-stage-letters")],o);export{o as HudStageLetters};
