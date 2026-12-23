import{r as l,t as $,i as x,W as ft,bC as Te,a as Ue,ax as X,b as p,d as f,bD as Ge,N as at,O as rt,e as r,bE as ze,bF as He,Y as W,V as g,a1 as A,A as d,n as R,bG as We,bH as Mt,bI as Ft,c as y,bJ as Ke,bK as Ye,bL as Ve,bM as Je,bN as Xe,bO as Qe,bP as Ze,bQ as re,bR as ts,g as ct,bS as es,a6 as ss,$ as oe,bT as ne,bU as is,bV as as,ak as le,bW as rs,a5 as os,bX as de,bY as ns,D as L,aO as Ut,bZ as ls,aQ as ds,aa as cs,b_ as hs,f as qt,q as Y,X as ce,b$ as Gt,j as wt,c0 as us,c1 as ps,k as he,al as Re,c2 as ms,a2 as Bt,aS as N,U as fs,ai as gs,a0 as Pe,c3 as De,c4 as Oe,a4 as Zt,bc as Ie,aJ as ue,c5 as pe,c6 as st,c7 as ys,c8 as vs,c9 as bs,ca as $s,cb as zt,w as Lt,cc as ws,cd as ks,ce as Ht,Q as xs}from"./app.js";import{S as je}from"./stage-element.js";import{I as Es,s as Ss,f as Cs}from"./index-model.js";import{t as _s,n as As,l as Ts,M as Rs}from"./mail-test.js";import"./hud-clamp.js";import{e as Ps,a as Ds,S as Os,b as Is,d as js,w as qs,o as Bs,c as Ls,s as Ns}from"./save-file.js";import{B as qe,b as Ms}from"./busy-controller.js";import"./hud-busy-button.js";import"./hud-browser-permission.js";var Fs=Object.defineProperty,Us=Object.getOwnPropertyDescriptor,yt=(t,e,s,i)=>{for(var a=i>1?void 0:i?Us(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Fs(e,s,a),a};let ht=class extends x{constructor(){super(...arguments),this.errors={},this.saving=!1,this.note="",this.failed="",this.acct=new ft(this,Te),this.filled=!1,this.offSandbox=null,this.keptAside=null,this.setup=null,this.setupError="",this.setupCtrl=null}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),Ue(this),this.loadSetup(),this.offSandbox=X(t=>{this.errors={},this.note="",this.failed="";const e=this.querySelector("#account-name"),s=this.querySelector("#account-email");if(t){e&&s&&!this.keptAside&&(this.keptAside={name:e.value,email:s.value});return}const i=this.keptAside;this.keptAside=null,i&&e&&s?(e.value=i.name,s.value=i.email):(this.filled=!1,this.requestUpdate())})}disconnectedCallback(){super.disconnectedCallback(),this.offSandbox?.(),this.setupCtrl?.abort()}async loadSetup(){this.setupCtrl?.abort();const t=this.setupCtrl=new AbortController;this.setupError="";try{const e=await p.setup.status({signal:t.signal});this.setupCtrl===t&&(this.setup=e)}catch(e){if(f(e)||this.setupCtrl!==t)return;this.setupError=e instanceof Error?e.message:String(e)}}onSetupAction(t){t.target==="profile"?location.hash=Ge("settings","profile"):t.id==="latex"?p.setup.warmup().catch(()=>{}).then(()=>this.loadSetup()):t.target&&at(rt.setupAgain,{step:t.target})}setupSection(){const t=this.setupError?r`<hud-error variant="block" data-testid="setup-status-error" heading="Couldn't read the setup status" message=${this.setupError} @hud-retry=${()=>{this.loadSetup()}}></hud-error>`:this.setup?r`<hud-setup-checklist labelled-by="h-setup" .status=${this.setup} @hud-setup-action=${e=>this.onSetupAction(e.detail.row)}></hud-setup-checklist>`:r`<hud-state kind="loading" heading="Checking your setup…"></hud-state>`;return r`<section class="panel narrow" aria-labelledby="h-setup" data-testid="settings-setup">
      <h2 id="h-setup">Setup</h2>
      <p class="hint">
        What’s set up on this computer.<hud-info-tip
          label="About setup"
          text="The same list as the last step of the first-run setup. Each row has one action. Run setup again walks through the optional steps once more; nothing you already set up is lost."
        ></hud-info-tip>
      </p>
      ${t}
      <div class="actions">
        <button type="button" class="btn" data-testid="setup-again" @click=${()=>at(rt.setupAgain,{step:"resume"})}>
          <sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Run setup again
        </button>
      </div>
    </section>`}updated(){const t=this.acct.value;t&&!this.filled&&(this.filled=!0,this.input("account-name").value=t.name,this.input("account-email").value=t.email)}input(t){return this.querySelector(`#${t}`)}async save(t){if(t?.preventDefault(),this.saving)return;const e=this.input("account-name").value,s=this.input("account-email").value;if(this.errors=ze(e,s),this.note="",this.failed="",this.errors.name||this.errors.email){await this.updateComplete,this.input(this.errors.name?"account-name":"account-email").focus();return}this.saving=!0;try{const i=await He(e,s);this.input("account-name").value=i.name,this.input("account-email").value=i.email;const a=W.active.get();this.note=a?"Saved (tutorial: nothing was stored).":"Saved.",g.show({message:a?"Tutorial: the account shows as saved. Your real name and email come back when the tutorial ends.":"Account saved",variant:"ok",key:"account"}),await this.updateComplete,A("settings:account-saved")}catch(i){this.failed=i instanceof Error?i.message:String(i)}finally{this.saving=!1}}field(t,e,s,i,a,o){const n=this.errors[s];return r`<div class="field">
      <label class="field-label" for=${t}>${e}</label>
      <input
        id=${t}
        class="field-input"
        data-testid=${t}
        data-tutorial=${t}
        type=${i}
        maxlength=${o}
        autocomplete=${a}
        required
        aria-invalid=${n?"true":"false"}
        aria-describedby=${n?`${t}-error`:d}
        @input=${()=>{this.errors[s]&&(this.errors={...this.errors,[s]:void 0}),this.note=""}}
      />
      ${n?r`<p class="field-error" id="${t}-error"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${n}</p>`:d}
    </div>`}render(){return r`<section class="panel narrow" aria-labelledby="h-account">
      <h2 id="h-account">Account</h2>
      <p class="hint">
        Used across the app (Gmail sender, letters); stays on this computer.<hud-info-tip
          label="About your account"
          text="Your name and email are used as defaults across the app (Gmail sender, letters). They stay on this computer. Your resume header comes from the Profile tab."
        ></hud-info-tip>
      </p>
      <form class="account-form" novalidate autocomplete="on" @submit=${t=>{this.save(t)}}>
        ${this.field("account-name","Name","name","text","name",100)} ${this.field("account-email","Email","email","email","email",254)}
        ${this.failed?r`<hud-error class="panel-banner" variant="banner" no-dismiss data-testid="account-error" heading="Not saved" message=${this.failed} @hud-retry=${()=>{this.save()}}></hud-error>`:d}
        <div class="actions">
          <button type="submit" class="btn primary" data-testid="account-save" data-tutorial="account-save" aria-busy=${this.saving?"true":"false"} ?disabled=${this.saving}>
            ${this.saving?r`<span class="spin" aria-hidden="true"></span>Saving…`:"Save"}
          </button>
          <button type="button" class="btn ghost" data-testid="tour-replay" data-tutorial="account-tour-replay" @click=${()=>at(rt.tourStart)}>
            <sl-icon name="question-circle" aria-hidden="true"></sl-icon>Replay the tour
          </button>
          <span class="note ok" data-testid="account-note" role="status">${this.note}</span>
        </div>
      </form>
    </section>
    ${this.setupSection()}`}};yt([l()],ht.prototype,"errors",2);yt([l()],ht.prototype,"saving",2);yt([l()],ht.prototype,"note",2);yt([l()],ht.prototype,"failed",2);yt([l()],ht.prototype,"setup",2);yt([l()],ht.prototype,"setupError",2);ht=yt([$("hud-settings-account")],ht);var Gs=Object.defineProperty,zs=Object.getOwnPropertyDescriptor,S=(t,e,s,i)=>{for(var a=i>1?void 0:i?zs(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Gs(e,s,a),a};let dt=null;const Hs=t=>`${t} ${t===1?"field needs":"fields need"} attention`;let w=class extends x{constructor(){super(...arguments),this.active=!1,this.doc=null,this.loadError="",this.links=null,this.saving=!1,this.saveError=null,this.dialogOpen=!1,this.view="drop",this.importDoc=null,this.importLoading=!1,this.importLoadError=null,this.ticked=new Set,this.swapped=new Set,this.applying=!1,this.applyError="",this.applyNote="",this.removing="",this.removeError="",this.tutorial=new ft(this,W.active),this.offSandbox=null,this.keptAside=null,this.loadSeq=0,this.lastRemove="",this.importSeq=0}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),We(this),this.offSandbox=X(t=>{if(t)this.keptAside||(this.keptAside={draft:dt?Mt(dt):null}),dt=null;else{const e=this.keptAside;this.keptAside=null,dt=e?.draft??null}this.closeImport(!1),this.saveError=null,this.doc=null,this.links=null,this.active&&this.load()})}disconnectedCallback(){super.disconnectedCallback(),this.offSandbox?.()}willUpdate(t){t.has("active")&&this.active&&this.load()}async load(){const t=++this.loadSeq;try{const e=await p.sources.get();if(t!==this.loadSeq)return;this.doc=e,this.loadError="",this.links=dt?Mt(dt):Ft(e.links)}catch(e){if(f(e)||t!==this.loadSeq)return;this.loadError=e instanceof Error?e.message:String(e)}}get needsHttps(){const t=this.doc?.links;return t?new Set([t.linkedin,t.github,t.x,t.portfolio,...t.other].filter(e=>e&&!e.valid).map(e=>e.url)):new Set}fields(){return this.querySelector("hud-link-fields")}changed(){this.dispatchEvent(new CustomEvent("hud-profile-changed",{bubbles:!0,composed:!0}))}async save(){if(this.saving||!this.doc||!this.links)return;const t=this.fields(),e=t?.validate()??{},s=Object.keys(e).length;if(s){await t?.updateComplete,t?.focusFirstError(),y(Hs(s));return}const i=!!this.saveError;this.saving=!0;try{const a=await p.sources.save({links:Ke(this.links),profile_rev:this.doc.profile_rev});dt=null,this.doc=a.sources,this.links=Ft(a.sources.links),this.saveError=null,g.show({message:"Links saved",variant:"ok",key:"sources"}),y("Links saved"),this.changed(),await this.updateComplete,this.querySelector('[data-testid="sources-save"]')?.focus(),A("settings:sources-saved")}catch(a){if(f(a))return;const o=a instanceof ct?a:null,n=[];if(o?.code==="invalid_input"){const h=Array.isArray(o.body?.errors)?o.body.errors:[];t?.setErrors(h);for(const u of h)u.field.startsWith("links.")||n.push(u.message);await t?.updateComplete,t?.focusFirstError()}else if(o?.code==="profile_changed")try{const h=await p.sources.get();this.doc&&(this.doc={...h})}catch{}const c=a instanceof Error?a.message:String(a);this.saveError={message:c,details:n},i&&y(`Links not saved: ${c}`),o?.code!=="invalid_input"&&this.focusRetry("sources-error")}finally{this.saving=!1}}focusRetry(t){this.updateComplete.then(()=>this.querySelector(`[data-testid="${t}"]`)?.focusRetry())}dialog(){return this.querySelector("dialog")}async openImport(t){this.importSeq++,this.dialogOpen=!0,this.view=t?"review":"drop",this.importDoc=null,this.ticked=new Set,this.swapped=new Set,this.applyError="",this.applyNote="",this.importLoadError=null,await this.updateComplete;const e=this.dialog();if(e&&!e.open)try{e.showModal()}catch{e.setAttribute("open","")}this.querySelector("#ps-import-title")?.focus(),t&&await this.loadImport(t,null)}async loadImport(t,e){const s=this.importSeq;this.importLoading=!0,this.importLoadError=null;try{const i=await p.sources.importGet(t);if(s!==this.importSeq||!this.dialogOpen)return;this.showReview(i,e)}catch(i){if(f(i)||s!==this.importSeq)return;this.importLoadError={id:t,message:i instanceof Error?i.message:String(i)}}finally{this.importLoading=!1}}showReview(t,e){this.importDoc=t;const s=new Set(t.proposals.map(i=>i.id));this.ticked=e?new Set([...e].filter(i=>s.has(i))):Ye(t.proposals),this.swapped=e?new Set([...this.swapped].filter(i=>s.has(i))):new Set,this.view="review",this.updateComplete.then(()=>{this.querySelector("#ps-import-title")?.focus(),A("sources:import-ready")})}closeImport(t=!0){this.dialogOpen&&(this.importSeq++,this.importLoading=!1,this.querySelector("hud-resume-drop")?.cancel(!1),this.dialog()?.close(),this.dialogOpen=!1,this.importDoc=null,this.doc&&this.load(),t&&this.updateComplete.then(()=>this.querySelector('[data-testid="sources-import"]')?.focus()))}async useAnother(){this.view="drop",this.applyError="",this.applyNote="",await this.updateComplete;const t=this.querySelector("hud-resume-drop");await t?.updateComplete,t?.focusChoose()}async apply(){const t=this.importDoc;if(!t||this.applying)return;const e=this.querySelector("hud-import-review");if(!(e&&!e.checkRoles())){if(!Ve(t,this.ticked).length){this.applyNote="Tick at least one entry to add, or close this.";return}this.applyNote="",this.applying=!0,this.applyError="";try{const s=await p.sources.apply(t.import.id,Je(t,this.ticked,void 0,void 0,this.swapped)),i=Xe(s.applied),a=s.skipped.filter(n=>n.code==="same").length,o=a?`. ${a} ${a===1?"was":"were"} already there`:"";g.show({message:i?`Added ${Qe(i)} to your profile${o}`:`Nothing added${o}`,variant:"ok",key:"sources",action:i?{label:"Undo",run:()=>{this.undo()}}:void 0}),this.closeImport(!0),this.changed(),await this.updateComplete,A("sources:import-applied")}catch(s){if(f(s))return;const i=s instanceof ct?s:null;i?.code==="profile_changed"?await this.loadImport(t.import.id,this.ticked):i?.code==="role_without_bullets"&&i.field&&e?.showRoleError(i.field),this.applyError=s instanceof Error?s.message:String(s),i?.code==="role_without_bullets"&&i.field||this.focusRetry("import-error")}finally{this.applying=!1}}}async undo(){try{const t=await p.profile.undo();g.show({message:t.undone?"Undone":"Nothing to undo",variant:"ok",key:"sources"}),this.changed(),this.load()}catch(t){g.show({message:`Not undone: ${t instanceof Error?t.message:String(t)}`,variant:"error",key:"sources",action:{label:"Retry",run:()=>{this.undo()}}})}}async removeImport(t){if(!this.removing){this.lastRemove=t,this.removing=t,this.removeError="";try{await p.sources.importDelete(t),y("Resume removed"),await this.load(),await this.updateComplete,this.querySelector('[data-testid="sources-import"]')?.focus()}catch(e){if(f(e))return;this.removeError=e instanceof Error?e.message:String(e),this.focusRetry("sources-remove-error")}finally{this.removing=""}}}files(t){return r`<h3 class="ps-sub" id="h-p-sources-files">Stored resumes</h3>
      ${this.removeError?r`<hud-error variant="banner" data-testid="sources-remove-error" retry-testid="sources-remove-retry" heading="Not removed" message=${this.removeError} @hud-retry=${()=>this.lastRemove&&void this.removeImport(this.lastRemove)}></hud-error>`:d}
      <div data-testid="sources-files">
        ${t.imports.length?r`<ul class="ps-files" aria-labelledby="h-p-sources-files">
              ${t.imports.map(e=>r`<li class="ps-file">
                  <sl-icon name="file-earmark-text" class="icon-md" aria-hidden="true"></sl-icon>
                  <hud-clamp class="ps-file-name" data-testid="sources-file-name">${e.file_name}</hud-clamp>
                  <hud-chip>${e.kind.toUpperCase()}</hud-chip>
                  <span class="rd-meta">${Ze(e.size)} · ${new Date(e.uploaded_ms).toLocaleDateString()}</span>
                  <span class="rd-actions">
                    <button type="button" class="btn sm" data-testid="sources-review-${e.id}" aria-label="Review ${e.file_name} again" @click=${()=>{this.openImport(e.id)}}>Review again</button>
                    <hud-confirm-delete size="sm" label="Remove" data-testid="sources-remove-${e.id}" item=${e.file_name} @hud-confirm=${()=>{this.removeImport(e.id)}}></hud-confirm-delete>
                  </span>
                </li>`)}
            </ul>`:r`<p class="ps-empty">No resume stored. Import one to add roles, education and skills from it.</p>`}
      </div>`}importDialog(){return r`<dialog
      class="dlg lg ps-dialog"
      data-testid=${this.dialogOpen?"import-dialog":d}
      aria-labelledby="ps-import-title"
      @cancel=${t=>{t.preventDefault(),this.closeImport(!0)}}
    >
      ${this.dialogOpen?this.importContent():d}
    </dialog>`}importContent(){const t=this.importDoc;let e;if(this.view==="drop")e=r`<p class="wiz-hint">
          Read on this computer; nothing is added until you press Add to profile.<hud-info-tip
            in-modal
            label="About importing a resume"
            text="The file is read on this computer. You then choose, entry by entry, what goes into your profile. Nothing is added until you press Add to profile."
          ></hud-info-tip>
        </p>
        <hud-resume-drop @hud-import-ready=${a=>this.showReview(a.detail.doc,null)}></hud-resume-drop>`;else if(this.importLoading&&!t)e=r`<hud-state kind="loading" heading="Loading what was found…"></hud-state>`;else if(this.importLoadError&&!t){const{id:a}=this.importLoadError;e=r`<hud-error variant="block" data-testid="import-load-error" heading="Couldn't load this resume's entries" message=${this.importLoadError.message} @hud-retry=${()=>{this.loadImport(a,null)}}></hud-error>`}else t?e=r`<p class="wiz-hint">
          From ${t.import.file_name}.${re(t.proposals)?r` Untick what to leave out.<hud-info-tip
                  in-modal
                  label="About the entries found"
                  text="Each entry is text from the file, word for word. New roles and projects start ticked with their bullets: untick what to leave out, and check any role marked Check before you save."
                ></hud-info-tip>`:d}
        </p>
        <hud-import-review
          .proposals=${t.proposals}
          .ticked=${this.ticked}
          .notes=${t.notes}
          .swapped=${this.swapped}
          .dropped=${t.dropped}
          ?disabled=${this.applying}
          @hud-ticks-change=${a=>{this.ticked=a.detail.ticked,this.applyNote=""}}
          @hud-swap-change=${a=>{this.swapped=a.detail.swapped}}
        ></hud-import-review>`:e=r``;const s=this.view==="review"&&!!t&&!re(t.proposals),i=this.view==="review"?"Choose what to add":"Import from resume";return r`<header class="dlg-head">
        <h2 class="dlg-title" id="ps-import-title" tabindex="-1">${i}</h2>
        <button type="button" class="btn ghost icon-only sm dlg-close" data-testid="import-close" aria-label="Close ${i}" title="Close" @click=${()=>this.closeImport(!0)}>
          <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
        </button>
      </header>
      <div class="dlg-body">${e}</div>
      ${this.applyError?r`<div class="ps-error">
            <hud-error variant="banner" no-dismiss data-testid="import-error" retry-testid="import-retry" heading="Not added" message=${this.applyError} @hud-retry=${()=>{this.apply()}}></hud-error>
          </div>`:d}
      ${this.view==="review"&&t?r`<footer class="dlg-foot">
            ${this.applyNote?r`<p class="field-error" role="alert" data-testid="import-apply-note">${this.applyNote}</p>`:d}
            <button type="button" class="btn" data-testid="import-another" @click=${()=>{this.useAnother()}}>Use another file</button>
            ${s?r`<button type="button" class="btn primary" data-testid="import-done" @click=${()=>this.closeImport(!0)}>Close</button>`:r`<button type="button" class="btn primary" data-testid="import-apply" data-tutorial="import-apply" aria-busy=${this.applying?"true":"false"} aria-disabled=${this.applying?"true":"false"} @click=${()=>{this.apply()}}>
                  ${this.applying?r`<span class="spin" aria-hidden="true"></span>Adding…`:"Add to profile"}
                </button>`}
          </footer>`:d}`}render(){const t=this.tutorial.value;let e;if(this.loadError&&!this.doc)e=r`<hud-error variant="block" data-testid="sources-load-error" heading="Couldn't load your links" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`;else if(!this.doc||!this.links)e=r`<hud-state kind="loading" heading="Loading your links…"></hud-state>`;else{const s=this.doc;e=r`<div class="ps-links">
          <hud-link-fields
            anchors
            .value=${this.links}
            .needsHttps=${this.needsHttps}
            ?disabled=${this.saving}
            @hud-links-change=${i=>{this.links=i.detail.value,dt=ts(i.detail.value,Ft(s.links))?null:Mt(i.detail.value)}}
          ></hud-link-fields>
        </div>
        ${this.saveError?r`<hud-error variant="banner" no-dismiss data-testid="sources-error" retry-testid="sources-retry" heading="Links not saved" message=${this.saveError.message} note=${this.saveError.details.join(" ")} @hud-retry=${()=>{this.save()}}></hud-error>`:d}
        <div class="ps-actions">
          <button type="button" class="btn primary" data-testid="sources-save" data-tutorial="sources-save" aria-busy=${this.saving?"true":"false"} aria-disabled=${this.saving?"true":"false"} @click=${()=>{this.save()}}>
            ${this.saving?r`<span class="spin" aria-hidden="true"></span>Saving…`:"Save links"}
          </button>
          <button type="button" class="btn" data-testid="sources-import" data-tutorial="sources-import" aria-haspopup="dialog" @click=${()=>{this.openImport()}}>
            <sl-icon name="file-earmark-text" aria-hidden="true"></sl-icon>Import from resume
          </button>
        </div>
        ${this.files(s)}`}return r`<section class="panel" aria-labelledby="h-p-sources" data-testid="profile-sources" data-tutorial="sources-section">
      <h2 id="h-p-sources">Your links and resume</h2>
      <p class="note">
        ${t?"Tutorial: these are demo links and a demo resume. Yours are not shown, read or changed.":r`Links print on your resumes and are never opened.<hud-info-tip
              label="About your links"
              text="Links print on your resumes. They are stored as text and never opened. Imported resumes are read on this computer."
            ></hud-info-tip>`}
      </p>
      ${e} ${this.importDialog()}
    </section>`}};S([R({type:Boolean})],w.prototype,"active",2);S([l()],w.prototype,"doc",2);S([l()],w.prototype,"loadError",2);S([l()],w.prototype,"links",2);S([l()],w.prototype,"saving",2);S([l()],w.prototype,"saveError",2);S([l()],w.prototype,"dialogOpen",2);S([l()],w.prototype,"view",2);S([l()],w.prototype,"importDoc",2);S([l()],w.prototype,"importLoading",2);S([l()],w.prototype,"importLoadError",2);S([l()],w.prototype,"ticked",2);S([l()],w.prototype,"swapped",2);S([l()],w.prototype,"applying",2);S([l()],w.prototype,"applyError",2);S([l()],w.prototype,"applyNote",2);S([l()],w.prototype,"removing",2);S([l()],w.prototype,"removeError",2);w=S([$("hud-profile-sources")],w);var Ws=Object.defineProperty,Ks=Object.getOwnPropertyDescriptor,I=(t,e,s,i)=>{for(var a=i>1?void 0:i?Ks(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Ws(e,s,a),a};const Ys=2e3,Ct=t=>t.charAt(0).toUpperCase()+t.slice(1),Vs=new Set(["a short summary about you."]),Js=t=>ns(t)||Vs.has(t.trim().replace(/\s+/g," ").toLowerCase()),_t={headline:{word:"headline",prefix:"headline",op:"add_headline",doc:"headlines"},summary:{word:"summary",prefix:"summary",op:"add_summary",doc:"summaries"},skills:{word:"skills group",prefix:"skillgroup",op:"add_skill_group",doc:"skills"}},me=[{key:"start",label:"Start",placeholder:"e.g. May 2021"},{key:"end",label:"End",placeholder:"e.g. June 2023"}],J={role:{word:"role",prefix:"role",doc:"experience",add:"add_role",set:"set_role",datesOptional:!1,fields:[{key:"title",label:"Title",required:"Write the job title.",placeholder:"e.g. Data Analyst"},{key:"company",label:"Company",required:"Write the company.",placeholder:"e.g. Example Analytics"},{key:"location",label:"Location (optional)",placeholder:"e.g. Remote"},...me,{key:"bullet",label:"First bullet (optional)",placeholder:"What you did, with a result if you have one",long:!0}]},edu:{word:"education entry",prefix:"edu",doc:"education",add:"add_education",set:"set_education",datesOptional:!1,fields:[{key:"school",label:"School",required:"Write the school.",placeholder:"e.g. Sample State University"},{key:"degree",label:"Degree",required:"Write the degree.",placeholder:"e.g. B.S. in Statistics"},{key:"location",label:"Location (optional)",placeholder:"e.g. Springfield, Illinois"},...me]},project:{word:"project",prefix:"proj",doc:"projects",add:"add_project",set:"set_project",datesOptional:!0,fields:[{key:"name",label:"Name",required:"Write the project name.",placeholder:"e.g. Recipe Finder"},{key:"stack",label:"Stack (optional)",placeholder:"e.g. Python, SQLite"},{key:"start",label:"Start (optional)",placeholder:"e.g. 2023"},{key:"end",label:"End (optional)",placeholder:"e.g. 2024"},{key:"bullet",label:"First bullet (optional)",placeholder:"What it does, with a result if you have one",long:!0}]}},Xs=/^(?!.*--)[A-Za-z0-9\u00C0-\u024F .,/'-]{0,40}$/;function At(t,e){return t==="role"?`${e.title} · ${e.company}`:t==="edu"?`${e.degree} · ${e.school}`:e.name}const U=new Map;let T=class extends x{constructor(){super(...arguments),this.active=!1,this.doc=null,this.loadError="",this.busy=!1,this.staleCount=null,this.opError=null,this.editing=new Set,this.flash=null,this.selected=null,this.flashTimer=null,this.adding=null,this.addingSection=null,this.sectionText="",this.sectionCategory="",this.entryForm=null,this.entryDraft={},this.entryPresent=!1,this.entryErr={},this.addingProject=null,this.projText="",this.emptyErr=new Set,this.addText="",this.tutorial=new ft(this,W.active),this.offSandbox=null,this.keptAside=null,this.offContext=null,this.offGoto=null,this.onGoto=()=>this.takePendingGoto(),this.onAssistantChanged=t=>{(t.detail?.areas??[]).includes("profile")&&this.active&&this.load()}}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),this.offGoto=es.subscribe(()=>this.takePendingGoto()),this.offContext=ss.subscribe(t=>{this.selected&&!(t.item?.kind==="profile_item"&&t.item.id===this.selected)&&(this.selected=null)}),window.addEventListener(oe,this.onAssistantChanged),window.addEventListener(ne,this.onGoto),this.offSandbox=X(t=>{if(t)this.keptAside||(this.keptAside={drafts:new Map(U),editing:new Set(this.editing)}),U.clear(),this.editing=new Set;else{U.clear();const e=this.keptAside;this.keptAside=null;for(const[s,i]of e?.drafts??[])U.set(s,i);this.editing=new Set(e?.editing??[])}this.adding=null,this.entryForm=null,this.addingProject=null,this.opError=null,this.doc=null,this.active&&this.load()})}takePendingGoto(){if(!this.active||!this.doc)return;const t=is(["profile_item"]);if(!t)return;const e=this.resolveLine(t);e?this.focusItem(e):as()}resolveLine(t){const e=this.doc;if(!e)return null;const s=n=>(n??"").replace(/\s+/g," ").trim().toLowerCase();if(t.section==="role"||t.section==="edu"||t.section==="project"){const n=t.section,c=e[J[n].doc]??[],h=s(t.text),u=t.id?c.find(m=>m.id===t.id):void 0;return u&&(!h||s(At(n,u))===h)?u.id:c.find(m=>h&&s(At(n,m))===h)?.id??null}const i=[...e.headlines,...e.summaries,...e.skills,...e.experience.flatMap(n=>n.bullets),...e.projects.flatMap(n=>n.bullets)];if(t.resolved)return t.id&&i.some(n=>n.id===t.id)?t.id:null;const a=i.filter(n=>!t.section||n.id.startsWith(`${t.section}/`)),o=s(t.text);if(t.id){const n=a.find(c=>c.id===t.id);if(n&&(!o||s(n.text)===o))return n.id}return a.find(n=>o&&s(n.text)===o)?.id??(t.category?a.find(n=>s(n.category)===s(t.category))?.id:void 0)??null}async focusItem(t){this.flashTimer&&clearTimeout(this.flashTimer),this.flash=t,this.flashTimer=setTimeout(()=>{this.flash=null,this.flashTimer=null},Ys),await this.updateComplete;const e=this.querySelector(`.pentry[data-id="${CSS.escape(t)}"]`),s=e??this.querySelector(`.pitem[data-id="${CSS.escape(t)}"]`);s?.scrollIntoView?.({block:"center"}),s?.querySelector(e?'[data-testid="pentry-edit"]':'[data-testid="pitem-edit"]')?.focus({preventScroll:!0})}syncUnsaved(){const t=this.doc,e=new Map;if(t)for(const i of[...t.headlines,...t.summaries,...t.skills,...t.experience.flatMap(a=>a.bullets),...t.projects.flatMap(a=>a.bullets)])e.set(i.id,i.text);const s=[...this.editing].find(i=>U.has(i)&&U.get(i)!==e.get(i))??null;le("profile_item",s)}updated(t){super.updated(t),this.syncUnsaved()}disconnectedCallback(){super.disconnectedCallback(),this.offContext?.(),this.offContext=null,this.offGoto?.(),this.offGoto=null,window.removeEventListener(oe,this.onAssistantChanged),window.removeEventListener(ne,this.onGoto),this.flashTimer&&clearTimeout(this.flashTimer),le("profile_item",null),this.offSandbox?.()}willUpdate(t){t.has("active")&&this.active&&this.load()}async load(){try{this.doc=await p.profile.doc(),this.loadError="",this.loadStale();const t=this.entryForm;if(t?.id){const e=this.entries(t.kind).find(s=>s.id===t.id);(!e||At(t.kind,e)!==t.heading)&&this.closeEntry()}await this.updateComplete,this.takePendingGoto()}catch(t){if(f(t))return;this.loadError=t instanceof Error?t.message:String(t)}}async loadStale(){try{this.staleCount=(await p.applications.buildState()).stale}catch{this.staleCount=null}}async op(t,e,s){if(this.busy)return;this.busy=!0,this.opError=null;let i=!1,a=null;try{a=(await p.profile.op(t))?.id??null,i=!0,t.op==="set_text"&&t.id&&(U.delete(t.id),this.editing=new Set([...this.editing].filter(o=>o!==t.id))),t.op==="add_bullet"&&(this.adding=null,this.addText=""),(t.op==="add_headline"||t.op==="add_summary"||t.op==="add_skill_group")&&(this.addingSection=null,this.sectionText="",this.sectionCategory=""),Object.values(J).some(o=>o.add===t.op||o.set===t.op)&&(this.entryForm=null,this.entryDraft={},this.entryErr={}),t.op==="add_project_bullet"&&(this.addingProject=null,this.projText=""),e&&(g.show({message:e,variant:"ok",key:"profile"}),y(e))}catch(o){this.opError={message:o instanceof Error?o.message:String(o),retry:()=>{this.op(t,e,s)}}}finally{this.busy=!1,await this.load()}if(s){await this.updateComplete;const o=typeof s=="function"?s(i?a:null):s,n=this.querySelector(o);n?.focus({preventScroll:!0}),n?.scrollIntoView?.({block:"center"})}i&&(await this.updateComplete,A("settings:profile-saved"))}async undo(){if(!this.busy){this.busy=!0,this.opError=null;try{const t=await p.profile.undo(),e=t.undone?"Undone":"Nothing to undo";g.show({message:t.warning?`${e}. ${t.warning}`:e,variant:t.warning?"error":"ok",key:"profile"}),y(e),t.undone&&this.updateComplete.then(()=>A("settings:profile-undone"))}catch(t){this.opError={message:`Not undone: ${t instanceof Error?t.message:String(t)}`,retry:()=>{this.undo()}}}finally{this.busy=!1,await this.load()}}}startEdit(t,e){U.has(t)||U.set(t,e),this.editing=new Set([...this.editing,t]),this.updateComplete.then(()=>this.querySelector(`.pitem[data-id="${CSS.escape(t)}"] textarea`)?.focus())}cancelEdit(t){U.delete(t),this.opError=null,this.clearEmpty(t),this.editing=new Set([...this.editing].filter(e=>e!==t)),this.updateComplete.then(()=>this.querySelector(`.pitem[data-id="${CSS.escape(t)}"] [data-testid="pitem-edit"]`)?.focus())}clearEmpty(t){if(!this.emptyErr.has(t))return;const e=new Set(this.emptyErr);e.delete(t),this.emptyErr=e}saveLine(t,e){const s=U.get(t.id)??t.text;if(!s.trim()){this.emptyErr=new Set([...this.emptyErr,t.id]),this.updateComplete.then(()=>this.querySelector(`${e} textarea`)?.focus());return}this.op({op:"set_text",id:t.id,text:s},"Saved to profile",`${e} [data-testid="pitem-edit"]`)}addBullet(t){const e=`add-${t}`;if(!this.addText.trim()){this.emptyErr=new Set([...this.emptyErr,e]),this.updateComplete.then(()=>this.querySelector(`[data-add-role="${t}"] textarea`)?.focus());return}this.op({op:"add_bullet",role:t,text:this.addText},"Bullet added")}closeAdd(t=!1){const e=this.adding;this.adding=null,this.addText="",this.opError=null,e!==null&&(this.clearEmpty(`add-${e}`),t&&this.updateComplete.then(()=>this.querySelector(`[data-testid="add-bullet-${e}"]`)?.focus()))}commitBoost(t,e){const s=Number(e.value);if(e.value.trim()===""||!Number.isFinite(s)||s<-5||s>10){e.value=String(t.boost||0);return}s!==(t.boost||0)&&this.op({op:"boost",id:t.id,boost:s},"Priority saved")}onEditorKey(t,e){t.key!=="Escape"||this.busy||(t.preventDefault(),t.stopPropagation(),this.cancelEdit(e))}text(t){return rs(t).map(e=>e.bold?r`<b>${e.text}</b>`:e.text)}item(t,e,s=d,i=!1,a=!1,o=d){const n=this.editing.has(t.id),c=Js(t.text),h=`.pitem[data-id="${CSS.escape(t.id)}"]`,u=`pitem-err-${t.id}`,m=this.emptyErr.has(t.id),It=this.doc?.experience[0]?.bullets[0]?.id===t.id,$t=F=>this.select(t,e,F.type==="click");return r`<div
      class="pitem ${i?"pinned":""} ${a?"bullet":""} ${this.flash===t.id?"improve-target":""} ${this.selected===t.id?"selected":""}"
      data-id=${t.id}
      data-tutorial=${It?"profile-item":d}
      aria-current=${this.selected===t.id?"true":d}
      @focusin=${$t}
      @click=${$t}
    >
      ${n?r`<textarea
              class="field-input"
              data-size="sm"
              data-testid="pitem-text"
              data-tutorial="profile-text"
              aria-label="Text of ${e}"
              aria-invalid=${m?"true":"false"}
              aria-describedby=${m?u:d}
              .value=${U.get(t.id)??(c?"":t.text)}
              placeholder=${c?t.text:d}
              @input=${F=>{U.set(t.id,F.target.value),this.clearEmpty(t.id),this.syncUnsaved()}}
              @keydown=${F=>this.onEditorKey(F,t.id)}
            ></textarea>
            ${m?r`<p class="field-error" id=${u} data-testid="pitem-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Write something, or press Cancel to keep the line as it was.</p>`:d}
            <div class="editor" @keydown=${F=>this.onEditorKey(F,t.id)}>
              <button
                type="button"
                class="btn sm primary"
                data-testid="pitem-save"
                data-tutorial="profile-save"
                aria-busy=${this.busy?"true":"false"}
                ?disabled=${this.busy}
                @click=${()=>this.saveLine(t,h)}
              >
                ${this.busy?r`<span class="spin" aria-hidden="true"></span>Saving…`:"Save everywhere"}
              </button>
              <button type="button" class="btn sm ghost" data-testid="pitem-cancel" @click=${()=>this.cancelEdit(t.id)}>Cancel</button>
            </div>`:r`<div class="ptext ${c?"is-template":""}">${i?r`<sl-icon class="pin-mark" name="pin-angle-fill" aria-hidden="true"></sl-icon>`:d}${this.text(t.text)}${c?r` <hud-chip class="tpl-tag" data-testid="pitem-template">Placeholder: replace it</hud-chip>`:d}</div>
            ${a?r`<div class="pactions">
                  <div class="ptools">${this.editButton(t,e,c)} ${s}</div>
                  ${o}
                </div>`:r`<div class="pactions">${this.editButton(t,e,c)} ${s} ${o}</div>`}`}
    </div>`}editButton(t,e,s){return r`<button type="button" class="btn sm" data-testid="pitem-edit" data-tutorial="profile-edit" aria-label="Edit ${e}" ?disabled=${this.busy} @click=${()=>this.startEdit(t.id,s?"":t.text)}>
      <sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit
    </button>`}select(t,e,s=!1){const i=this.selected!==t.id;this.selected=t.id,os({kind:"profile_item",id:t.id,label:Ct(e)}),s&&i&&y(`Assistant context: ${Ct(e)}`),A("profile:item-selected")}onArmed(t){t.target.closest(".pitem")?.classList.toggle("arming",t.detail.armed)}bullet(t,e,s){const i=`bullet ${s+1} of ${t.title}`,a=`.pitem[data-id="${CSS.escape(e.id)}"]`,o=`prio-${e.id}`,n=r`<button
        type="button"
        class="btn sm pin-btn"
        data-testid="pitem-pin"
        data-tutorial="profile-pin"
        aria-pressed=${e.pin?"true":"false"}
        aria-label="${e.pin?"Pinned":"Pin"}: always include ${i}"
        ?disabled=${this.busy}
        @click=${()=>{this.op({op:"pin",id:e.id,pin:!e.pin},e.pin?"Unpinned":"Pinned",`${a} [data-testid="pitem-pin"]`)}}
      >
        <sl-icon name=${e.pin?"pin-angle-fill":"pin-angle"} aria-hidden="true"></sl-icon>${e.pin?"Pinned":"Pin"}
      </button>
      <span class="porder">
      <span class="prio">
        <label class="prio-label" for=${o}>Priority</label>
        <input
          id=${o}
          type="number"
          step="0.5"
          min="-5"
          max="10"
          class="field-input"
          data-tutorial="profile-priority"
          data-testid="pitem-priority"
          .value=${String(e.boost||0)}
          aria-label="Priority of ${i} (from -5 to 10, higher is picked first)"
          ?disabled=${this.busy}
          @change=${h=>{const u=h.target;document.activeElement!==u&&!u.matches(":focus")&&this.commitBoost(e,u)}}
          @blur=${h=>this.commitBoost(e,h.target)}
          @keydown=${h=>{const u=h.target;h.key==="Enter"?(h.preventDefault(),this.commitBoost(e,u)):h.key==="Escape"&&(h.stopPropagation(),u.value=String(e.boost||0))}}
        />
      </span>
      <span class="btn-group" role="group" aria-label="Move ${i}">
        <sl-tooltip trigger="hover" content="Move up">
          <button type="button" class="btn sm icon-only" aria-label="Move ${i} up" ?disabled=${this.busy||s===0} @click=${()=>{this.op({op:"move",id:e.id,up:!0})}}>
            <sl-icon name="arrow-up" aria-hidden="true"></sl-icon>
          </button>
        </sl-tooltip>
        <sl-tooltip trigger="hover" content="Move down">
          <button type="button" class="btn sm icon-only" aria-label="Move ${i} down" ?disabled=${this.busy||s===t.bullets.length-1} @click=${()=>{this.op({op:"move",id:e.id,up:!1})}}>
            <sl-icon name="arrow-down" aria-hidden="true"></sl-icon>
          </button>
        </sl-tooltip>
      </span>
      </span>`,c=r`<hud-confirm-delete
      size="sm"
      item=${i}
      ?disabled=${this.busy}
      @armed-change=${h=>this.onArmed(h)}
      @hud-confirm=${()=>{this.op({op:"delete",id:e.id},"Bullet deleted. Undo last change brings it back.",'[data-testid="profile-undo"]')}}
    ></hud-confirm-delete>`;return this.item(e,i,n,e.pin,!0,c)}openSection(t){this.closeAdd(),this.closeEntry(),this.closeProjectAdd(),this.closeSection(),this.addingSection=t,this.updateComplete.then(()=>this.querySelector(`[data-testid="profile-new-${t}${t==="skills"?"-category":""}"]`)?.focus())}closeSection(t=!1){const e=this.addingSection;this.addingSection=null,this.sectionText="",this.sectionCategory="",e&&(this.clearEmpty(`new-${e}`),this.clearEmpty(`new-${e}-category`),t&&this.updateComplete.then(()=>this.querySelector(`[data-testid="profile-add-${e}"]`)?.focus()))}saveSection(t){const e=_t[t],s=[...t==="skills"&&!this.sectionCategory.trim()?[`new-${t}-category`]:[],...this.sectionText.trim()?[]:[`new-${t}`]];if(s.length){this.emptyErr=new Set([...this.emptyErr,...s]);const o=s[0]===`new-${t}-category`?`profile-new-${t}-category`:t==="skills"?`profile-new-${t}-items`:`profile-new-${t}`;this.updateComplete.then(()=>this.querySelector(`[data-testid="${o}"]`)?.focus());return}const i=t==="skills"?{op:e.op,category:this.sectionCategory.trim(),text:this.sectionText.trim()}:{op:e.op,text:this.sectionText.trim()},a=e.word.charAt(0).toUpperCase()+e.word.slice(1);this.op(i,`${a} added. Undo last change removes it.`,o=>o?`.pitem[data-id="${CSS.escape(o)}"] [data-testid="pitem-edit"]`:`[data-testid="profile-new-${t}-save"]`)}deleteSection(t,e,s){const i=_t[t],a=(this.doc?.[i.doc].length??1)-1,o=a>0?`.pitem[data-id="${i.prefix}/${Math.min(e,a-1)}"] [data-testid="pitem-edit"]`:`[data-testid="profile-add-${t}"]`,n=t==="summary"&&a===0?" New resumes are built without a Summary section.":"";this.op({op:"delete",id:`${i.prefix}/${e}`},`${s.charAt(0).toUpperCase()}${s.slice(1)} deleted.${n} Undo last change brings it back.`,o)}sectionDelete(t,e,s){return t==="headline"&&(this.doc?.[_t[t].doc].length??0)<=1?d:r`<hud-confirm-delete
      size="sm"
      data-testid="profile-del-${t}-${e}"
      item=${s}
      ?disabled=${this.busy}
      @armed-change=${a=>this.onArmed(a)}
      @hud-confirm=${()=>this.deleteSection(t,e,s)}
    ></hud-confirm-delete>`}sectionAddButton(t){return r`<div class="actions" ?hidden=${this.addingSection===t}>
      <button type="button" class="btn sm" data-testid="profile-add-${t}" data-tutorial="profile-add-${t}" ?disabled=${this.busy} @click=${()=>this.openSection(t)}>
        <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add ${_t[t].word}
      </button>
    </div>`}sectionForm(t){if(this.addingSection!==t)return d;const e=`new-${t}`,s=this.emptyErr.has(e),i=this.emptyErr.has(`${e}-category`),a=_t[t].word;return r`<div class="pitem add-form" data-add-section=${t} @keydown=${n=>{n.key==="Escape"&&(n.preventDefault(),n.stopPropagation(),this.closeSection(!0))}}>
      ${t==="skills"?r`<label class="field-label" for="profile-new-skills-category">Category</label>
            <input
              id="profile-new-skills-category"
              class="field-input"
              data-testid="profile-new-skills-category"
              maxlength="80"
              placeholder="e.g. Cloud"
              aria-invalid=${i?"true":"false"}
              aria-describedby=${i?`${e}-category-err`:d}
              @input=${n=>{this.sectionCategory=n.target.value,this.clearEmpty(`${e}-category`)}}
            />
            ${i?r`<p class="field-error" id="${e}-category-err" data-testid="profile-new-skills-category-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Name the group.</p>`:d}
            <label class="field-label" for="profile-new-skills-items">Skills, separated by commas</label>`:d}
      ${t==="skills"?d:r`<label class="field-label" for="profile-new-${t}">New ${a}</label>`}
      <textarea
        id=${t==="skills"?"profile-new-skills-items":`profile-new-${t}`}
        class="field-input"
        data-size="sm"
        data-testid=${t==="skills"?"profile-new-skills-items":`profile-new-${t}`}
        maxlength="2000"
        aria-invalid=${s?"true":"false"}
        aria-describedby=${s?`${e}-err`:d}
        placeholder=${t==="headline"?"New headline (a title and your key skills)":t==="summary"?"New summary (true, specific, two or three sentences)":"e.g. BigQuery, dbt, Airflow"}
        @input=${n=>{this.sectionText=n.target.value,this.clearEmpty(e)}}
      ></textarea>
      ${s?r`<p class="field-error" id="${e}-err" data-testid="profile-new-${t}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${t==="skills"?"Add at least one skill.":`Write a ${a}.`}</p>`:d}
      <div class="editor">
        <button type="button" class="btn sm primary" data-testid="profile-new-${t}-save" ?disabled=${this.busy} @click=${()=>this.saveSection(t)}>Save</button>
        <button type="button" class="btn sm ghost" data-testid="profile-new-${t}-cancel" @click=${()=>this.closeSection(!0)}>Cancel</button>
      </div>
    </div>`}entries(t){return this.doc?.[J[t].doc]??[]}entryKey(t,e,s){return`profile-${e?"new":"edit"}-${t}-${s}`}openEntry(t,e){this.closeAdd(),this.closeSection(),this.closeProjectAdd(),this.closeEntry();const s={};for(const a of J[t].fields)s[a.key]=e?String(e[a.key]??""):"";this.entryPresent=!!e&&e.end.trim().toLowerCase()==="present",this.entryPresent&&(s.end=""),this.entryDraft=s,this.entryErr={},this.entryForm={kind:t,id:e?.id??null,heading:e?At(t,e):void 0};const i=J[t].fields[0].key;this.updateComplete.then(()=>this.querySelector(`[data-testid="${this.entryKey(t,!e,i)}"]`)?.focus())}closeEntry(t=!1){const e=this.entryForm;if(this.entryForm=null,this.entryDraft={},this.entryErr={},this.opError=null,!e||!t)return;const s=e.id?`.pentry[data-id="${CSS.escape(e.id)}"] [data-testid="pentry-edit"]`:`[data-testid="profile-add-${e.kind}"]`;this.updateComplete.then(()=>this.querySelector(s)?.focus())}saveEntry(){const t=this.entryForm;if(!t)return;const e=J[t.kind],s=t.id===null,i=u=>(this.entryDraft[u]??"").trim(),a=this.entryPresent?"Present":i("end"),o={};for(const u of e.fields)u.required&&!i(u.key)&&(o[u.key]=u.required);for(const u of["start","end"])!(u==="end"&&this.entryPresent)&&!Xs.test(i(u))&&(o[u]="Use a plain date such as May 2021 (letters, digits, spaces, . , / ' -).");if(!o.start&&!i("start")&&(!e.datesOptional||a)&&(o.start="Add a start date."),!o.end&&!a&&(!e.datesOptional||i("start"))&&(o.end="Add an end date, or tick Present."),Object.keys(o).length){this.entryErr=o;const u=e.fields.find(m=>o[m.key]).key;this.updateComplete.then(()=>this.querySelector(`[data-testid="${this.entryKey(t.kind,s,u)}"]`)?.focus());return}const n={op:s?e.add:e.set};s||(n.id=t.id);for(const u of e.fields)(!u.long||s)&&(n[u.key]=u.key==="end"?a:i(u.key));const c=Ct(e.word),h=`[data-testid="${this.entryKey(t.kind,s,"save")}"]`;s?this.op(n,`${c} added. Undo last change removes it.`,u=>u?`.pentry[data-id="${CSS.escape(u)}"] [data-testid="pentry-edit"]`:h):this.op(n,`${c} saved`,u=>u===null&&this.entryForm?h:`.pentry[data-id="${CSS.escape(t.id)}"] [data-testid="pentry-edit"]`)}deleteEntry(t,e,s){const i=J[t],a=this.entries(t).length-1,o=a>0?`.pentry[data-id="${i.prefix}/${Math.min(e,a-1)}"] [data-testid="pentry-edit"]`:`[data-testid="profile-add-${t}"]`;this.entryForm?.id===`${i.prefix}/${e}`&&this.closeEntry(),this.op({op:"delete",id:`${i.prefix}/${e}`},`${Ct(s)} deleted. Undo last change brings it back.`,o)}moveEntry(t,e,s,i){const a=J[t],o=s?e-1:e+1;this.closeEntry(),this.op({op:"move",id:`${a.prefix}/${e}`,up:s},`${Ct(i)} moved ${s?"up":"down"}`,n=>{const c=n===null&&this.opError?e:o,h=`.pentry[data-id="${a.prefix}/${c}"]`,u=this.querySelector(`${h} [data-testid="pentry-${s?"up":"down"}"]`);return u&&!u.disabled?`${h} [data-testid="pentry-${s?"up":"down"}"]`:`${h} [data-testid="pentry-${s?"down":"up"}"]`})}entryHead(t,e,s,i){const a=J[t],o=At(t,e),n=`${a.word} ${o}`,c=this.entryForm?.id===e.id;return r`<div class="pentry-head">
        <h3 class="sub">${o}${i?r`<span class="sub-meta">${i}</span>`:d}</h3>
        <div class="pactions" ?hidden=${c}>
          <button type="button" class="btn sm" data-testid="pentry-edit" aria-label="Edit ${n}" ?disabled=${this.busy} @click=${()=>this.openEntry(t,e)}>
            <sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit
          </button>
          <span class="btn-group" role="group" aria-label="Move ${n}">
            <sl-tooltip trigger="hover" content="Move up">
              <button type="button" class="btn sm icon-only" data-testid="pentry-up" aria-label="Move ${n} up" ?disabled=${this.busy||e.index===0} @click=${()=>this.moveEntry(t,e.index,!0,a.word)}>
                <sl-icon name="arrow-up" aria-hidden="true"></sl-icon>
              </button>
            </sl-tooltip>
            <sl-tooltip trigger="hover" content="Move down">
              <button type="button" class="btn sm icon-only" data-testid="pentry-down" aria-label="Move ${n} down" ?disabled=${this.busy||e.index>=s-1} @click=${()=>this.moveEntry(t,e.index,!1,a.word)}>
                <sl-icon name="arrow-down" aria-hidden="true"></sl-icon>
              </button>
            </sl-tooltip>
          </span>
          <hud-confirm-delete
            size="sm"
            data-testid="profile-del-${t}-${e.index}"
            item=${n}
            question=${t==="role"?`Delete this role and its ${e.bullets.length} bullet${e.bullets.length===1?"":"s"}?`:t==="project"?`Delete this project and its ${e.bullets.length} bullet${e.bullets.length===1?"":"s"}?`:"Delete this education entry?"}
            ?disabled=${this.busy}
            @armed-change=${h=>h.target.closest(".pentry-head")?.classList.toggle("arming",h.detail.armed)}
            @hud-confirm=${()=>this.deleteEntry(t,e.index,a.word)}
          ></hud-confirm-delete>
        </div>
      </div>
      ${c?this.entryFormView(t):d}`}entryFormView(t){const e=this.entryForm;if(!e||e.kind!==t)return d;const s=e.id===null,i=J[t],a=c=>this.entryKey(t,s,c),o=c=>{c.key==="Escape"&&(c.preventDefault(),c.stopPropagation(),this.closeEntry(!0))},n=c=>{const h=this.entryErr[c.key],u=c.key==="end",m={id:a(c.key),invalid:h?"true":"false",describedby:h?`${a(c.key)}-err`:void 0},It=$t=>{if(this.entryDraft={...this.entryDraft,[c.key]:$t.target.value},h){const F={...this.entryErr};delete F[c.key],this.entryErr=F}};return r`<div class="entry-field ${c.long?"wide":""}">
        <label class="field-label" for=${m.id}>${c.label}</label>
        ${c.long?r`<textarea id=${m.id} class="field-input" data-size="sm" data-testid=${m.id} maxlength="2000" placeholder=${c.placeholder??""} .value=${this.entryDraft[c.key]??""} aria-invalid=${m.invalid} aria-describedby=${m.describedby??d} @input=${It}></textarea>`:r`<input
              id=${m.id}
              class="field-input"
              data-testid=${m.id}
              maxlength=${c.key==="start"||c.key==="end"?40:300}
              placeholder=${c.placeholder??""}
              .value=${u&&this.entryPresent?"Present":this.entryDraft[c.key]??""}
              ?disabled=${u&&this.entryPresent}
              aria-required=${c.required||!i.datesOptional&&(c.key==="start"||u)?"true":d}
              aria-invalid=${m.invalid}
              aria-describedby=${m.describedby??d}
              @input=${It}
            />`}
        ${u?r`<label class="check-row present"
              ><input
                type="checkbox"
                class="check"
                data-testid=${a("present")}
                aria-controls=${a("end")}
                .checked=${this.entryPresent}
                @change=${$t=>{this.entryPresent=$t.target.checked;const F={...this.entryErr};delete F.end,this.entryErr=F}}
              />Present (current)</label
            >`:d}
        ${h?r`<p class="field-error" id="${m.id}-err" data-testid="${m.id}-error"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${h}</p>`:d}
      </div>`};return r`<div class="pitem add-form entry-form" data-entry-form=${t} role="group" aria-label="${s?`New ${i.word}`:`Edit ${i.word} ${e.heading??""}`}" @keydown=${o}>
      <div class="entry-grid">
        ${i.fields.filter(c=>(s||!c.long)&&c.key!=="start"&&c.key!=="end"&&!c.long).map(n)}
        <div class="entry-dates">${i.fields.filter(c=>c.key==="start"||c.key==="end").map(n)}</div>
        ${i.fields.filter(c=>s&&c.long).map(n)}
      </div>
      <div class="editor">
        <button type="button" class="btn sm primary" data-testid=${a("save")} aria-busy=${this.busy?"true":"false"} ?disabled=${this.busy} @click=${()=>this.saveEntry()}>
          ${this.busy?r`<span class="spin" aria-hidden="true"></span>Saving…`:s?`Add ${i.word}`:"Save"}
        </button>
        <button type="button" class="btn sm ghost" data-testid=${a("cancel")} @click=${()=>this.closeEntry(!0)}>Cancel</button>
      </div>
    </div>`}entryAddButton(t){const e=this.entryForm?.kind===t&&this.entryForm.id===null;return r`${e?this.entryFormView(t):d}
      <div class="actions" ?hidden=${e}>
        <button type="button" class="btn sm" data-testid="profile-add-${t}" ?disabled=${this.busy} @click=${()=>this.openEntry(t,null)}>
          <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add ${J[t].word}
        </button>
      </div>`}closeProjectAdd(t=!1){const e=this.addingProject;this.addingProject=null,this.projText="",e!==null&&(this.clearEmpty(`addp-${e}`),t&&this.updateComplete.then(()=>this.querySelector(`[data-testid="add-proj-bullet-${e}"]`)?.focus()))}addProjectBullet(t){const e=`addp-${t}`;if(!this.projText.trim()){this.emptyErr=new Set([...this.emptyErr,e]),this.updateComplete.then(()=>this.querySelector(`[data-add-project="${t}"] textarea`)?.focus());return}this.op({op:"add_project_bullet",project:t,text:this.projText.trim()},"Bullet added",s=>s?`.pitem[data-id="${CSS.escape(s)}"] [data-testid="pitem-edit"]`:`[data-add-project="${t}"] textarea`)}projectAddForm(t){const e=`addp-${t}`,s=this.emptyErr.has(e);return r`<div class="pitem add-form" data-add-project=${t} @keydown=${a=>{a.key==="Escape"&&(a.preventDefault(),a.stopPropagation(),this.closeProjectAdd(!0))}}>
      <label class="field-label" for="new-proj-bullet-${t}">New bullet</label>
      <textarea
        id="new-proj-bullet-${t}"
        class="field-input"
        data-size="sm"
        maxlength="2000"
        aria-invalid=${s?"true":"false"}
        aria-describedby=${s?`${e}-err`:d}
        placeholder="True, specific, with a result if you have one"
        @input=${a=>{this.projText=a.target.value,this.clearEmpty(e)}}
      ></textarea>
      ${s?r`<p class="field-error" id="${e}-err" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Write the bullet first.</p>`:d}
      <div class="editor">
        <button type="button" class="btn sm primary" data-testid="add-proj-bullet-save" ?disabled=${this.busy} @click=${()=>this.addProjectBullet(t)}>Add bullet</button>
        <button type="button" class="btn sm ghost" @click=${()=>this.closeProjectAdd(!0)}>Cancel</button>
      </div>
    </div>`}dates(t){return t.replace(/\s*--\s*/," – ")}addForm(t){const e=`add-${t}`,s=this.emptyErr.has(e);return r`<div class="pitem" data-add-role=${t}>
      <textarea
        class="field-input"
        data-size="sm"
        aria-label="New bullet"
        data-tutorial="profile-new-bullet"
        aria-invalid=${s?"true":"false"}
        aria-describedby=${s?`${e}-err`:d}
        placeholder="New bullet (true, specific, with a result if you have one)"
        @input=${i=>{this.addText=i.target.value,this.clearEmpty(e)}}
      ></textarea>
      ${s?r`<p class="field-error" id="${e}-err" data-testid="pitem-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Write the bullet first.</p>`:d}
      <div class="editor">
        <button type="button" class="btn sm primary" data-tutorial="profile-add" ?disabled=${this.busy} @click=${()=>this.addBullet(t)}>Add</button>
        <button type="button" class="btn sm ghost" @click=${()=>this.closeAdd(!0)}>Cancel</button>
      </div>
    </div>`}render(){return r`<hud-profile-sources .active=${this.active} @hud-profile-changed=${()=>{this.load()}}></hud-profile-sources>${this.renderProfile()}`}renderProfile(){if(this.loadError&&!this.doc)return r`<hud-error variant="block" heading="Couldn't load your profile" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`;const t=this.doc;if(!t)return r`<hud-state kind="loading" heading="Loading your profile…"></hud-state>`;const e=this.tutorial.value;return r`
      <div class="profile-bar">
        <button type="button" class="btn" data-testid="profile-undo" data-tutorial="profile-undo" ?disabled=${!t.can_undo||this.busy} @click=${()=>{this.undo()}}>
          <sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Undo last change
        </button>
        ${!e&&this.staleCount===0?r`<span class="up-to-date" data-testid="profile-rebuild-none" role="status"><sl-icon name="check2-circle" aria-hidden="true"></sl-icon>All resumes are up to date</span>`:r`<a
              class="btn"
              href="#resumes"
              data-testid="profile-rebuild-link"
              data-tutorial="profile-rebuild"
              aria-disabled=${e?"true":"false"}
              @click=${s=>{e&&s.preventDefault()}}
              @auxclick=${s=>{e&&s.preventDefault()}}
              ><sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Rebuild stale resumes in Resumes${e?" (tutorial: disabled)":this.staleCount?` (${this.staleCount})`:""}</a
            >`}
        <span class="note" data-testid="profile-note"
          >${e?"Tutorial: a demo profile, not yours.":"Edits change data/profile.toml (backed up)."} Select a line, then open the Assistant (${de}).<hud-info-tip
            label="About editing your profile"
            text=${`${e?"Tutorial: this is a demo profile. Your profile is not shown or changed, and nothing is rebuilt.":"Edits change data/profile.toml (comments and formatting are kept; every change is backed up). Resumes built before an edit show as stale."} Click or tab to a line, then open the Assistant (${de}) to improve it.`}
          ></hud-info-tip
        ></span>
      </div>
      ${this.opError?r`<hud-error class="profile-error" variant="banner" no-dismiss data-testid="profile-error" heading=${this.opError.message} @hud-retry=${()=>this.opError?.retry()}></hud-error>`:d}
      <div class="two">
        <div class="col">
          <section class="panel" aria-labelledby="h-p-head"><h2 id="h-p-head">Headlines</h2>
            ${t.headlines.length?t.headlines.map((s,i)=>this.item(s,`headline ${i+1}`,d,!1,!1,this.sectionDelete("headline",i,`headline ${i+1}`))):r`<p class="pempty" data-testid="profile-empty-headline">No headline yet.</p>`}
            ${t.headlines.length===1?r`<p class="field-help" data-testid="profile-last-headline">Your profile needs at least one headline (every resume prints one under your name), so this one can't be deleted: edit it instead.</p>`:d}
            ${this.sectionForm("headline")} ${this.sectionAddButton("headline")}
          </section>
          <section class="panel" aria-labelledby="h-p-sum"><h2 id="h-p-sum">Summaries</h2>
            ${t.summaries.length?t.summaries.map((s,i)=>this.item(s,`summary ${i+1}`,d,!1,!1,this.sectionDelete("summary",i,`summary ${i+1}`))):r`<p class="pempty" data-testid="profile-empty-summary">No summary yet. Your resumes are built without a Summary section; add one to print it.</p>`}
            ${t.summaries.length===1?r`<p class="field-help" data-testid="profile-last-summary">This is your last summary. If you delete it, new resumes are built without a Summary section.</p>`:d}
            ${this.sectionForm("summary")} ${this.sectionAddButton("summary")}
          </section>
          <section class="panel" aria-labelledby="h-p-skills">
            <h2 id="h-p-skills">Skills</h2>
            ${t.skills.length?t.skills.map((s,i)=>r`<div class="pgroup"><h3 class="sub">${s.category}</h3>${this.item(s,`${s.category} skills`,d,!1,!1,this.sectionDelete("skills",i,`${s.category} skills group`))}</div>`):r`<p class="pempty" data-testid="profile-empty-skills">No skills yet. Add a group below, or import them under Your links and resume above.</p>`}
            ${this.sectionForm("skills")} ${this.sectionAddButton("skills")}
          </section>
        </div>
        <div class="col">
          <section class="panel" aria-labelledby="h-p-exp">
            <h2 id="h-p-exp">Experience</h2>
            ${t.experience.length?d:r`<p class="pempty" data-testid="profile-empty-role">No roles yet. Add one below, or import your resume under Your links and resume above.</p>`}
            ${t.experience.map(s=>r`<div class="pgroup pentry ${this.flash===s.id?"improve-target":""}" data-id=${s.id}>
                ${this.entryHead("role",s,t.experience.length,[this.dates(s.dates),s.location,`up to ${s.max_bullets} bullets`].filter(Boolean).join(" · "))}
                ${s.bullets.length?d:r`<p class="pempty">No bullets yet. Add the first one.</p>`}
                ${s.bullets.map((i,a)=>this.bullet(s,i,a))} ${this.adding===s.index?this.addForm(s.index):d}
                <div class="actions" ?hidden=${this.adding===s.index}>
                  <button type="button" class="btn sm" data-testid="add-bullet-${s.index}" data-tutorial="profile-add-bullet" aria-label="Add bullet to ${s.title} · ${s.company}" ?disabled=${this.busy} @click=${()=>{this.closeAdd(),this.closeEntry(),this.closeSection(),this.closeProjectAdd(),this.adding=s.index,this.updateComplete.then(()=>this.querySelector(`[data-add-role="${s.index}"] textarea`)?.focus())}}>
                    <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add bullet
                  </button>
                </div>
              </div>`)}
            ${this.entryAddButton("role")}
          </section>
          <section class="panel" aria-labelledby="h-p-proj">
            <h2 id="h-p-proj">Projects</h2>
            ${t.projects.length?d:r`<p class="pempty" data-testid="profile-empty-projects">No projects yet. Add one below.</p>`}
            ${t.projects.map(s=>r`<div class="pgroup pentry ${this.flash===s.id?"improve-target":""}" data-id=${s.id}>
                ${this.entryHead("project",s,t.projects.length,[s.stack,this.dates(s.dates??"")].filter(Boolean).join(" · "))}
                ${s.bullets.map((i,a)=>this.item(i,`bullet ${a+1} of ${s.name}`,d,!1,!1,s.bullets.length>1?r`<hud-confirm-delete
                          size="sm"
                          item="bullet ${a+1} of ${s.name}"
                          ?disabled=${this.busy}
                          @armed-change=${o=>this.onArmed(o)}
                          @hud-confirm=${()=>{this.op({op:"delete",id:i.id},"Bullet deleted. Undo last change brings it back.",'[data-testid="profile-undo"]')}}
                        ></hud-confirm-delete>`:d))}
                ${this.addingProject===s.index?this.projectAddForm(s.index):d}
                <div class="actions" ?hidden=${this.addingProject===s.index}>
                  <button type="button" class="btn sm" data-testid="add-proj-bullet-${s.index}" aria-label="Add bullet to ${s.name}" ?disabled=${this.busy} @click=${()=>{this.closeAdd(),this.closeEntry(),this.closeSection(),this.closeProjectAdd(),this.addingProject=s.index,this.updateComplete.then(()=>this.querySelector(`[data-add-project="${s.index}"] textarea`)?.focus())}}>
                    <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add bullet
                  </button>
                </div>
              </div>`)}
            ${this.entryAddButton("project")}
          </section>
          <section class="panel" aria-labelledby="h-p-edu">
            <h2 id="h-p-edu">Education</h2>
            ${(t.education??[]).length?d:r`<p class="pempty" data-testid="profile-empty-edu">No education yet. Add a school or course below.</p>`}
            ${(t.education??[]).map(s=>r`<div class="pgroup pentry ${this.flash===s.id?"improve-target":""}" data-id=${s.id}>
                ${this.entryHead("edu",s,(t.education??[]).length,[this.dates(s.dates),s.location].filter(Boolean).join(" · "))}
              </div>`)}
            ${this.entryAddButton("edu")}
          </section>
        </div>
      </div>
    `}};I([R({type:Boolean})],T.prototype,"active",2);I([l()],T.prototype,"doc",2);I([l()],T.prototype,"loadError",2);I([l()],T.prototype,"busy",2);I([l()],T.prototype,"staleCount",2);I([l()],T.prototype,"opError",2);I([l()],T.prototype,"editing",2);I([l()],T.prototype,"flash",2);I([l()],T.prototype,"selected",2);I([l()],T.prototype,"adding",2);I([l()],T.prototype,"addingSection",2);I([l()],T.prototype,"entryForm",2);I([l()],T.prototype,"entryPresent",2);I([l()],T.prototype,"entryErr",2);I([l()],T.prototype,"addingProject",2);I([l()],T.prototype,"emptyErr",2);T=I([$("hud-settings-profile")],T);var Qs=Object.defineProperty,Zs=Object.getOwnPropertyDescriptor,Q=(t,e,s,i)=>{for(var a=i>1?void 0:i?Zs(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Qs(e,s,a),a};const it="auto",fe=(t,e=90)=>t.length>e?`${t.slice(0,e-1)}…`:t;let K=class extends x{constructor(){super(...arguments),this.active=!1,this.doc=null,this.draft={},this.loading=!1,this.loadError="",this.saving=!1,this.saveError="",this.confirmReset=!1,this.note="",this.lastOp="save"}createRenderRoot(){return this}willUpdate(t){t.has("active")&&this.active&&!this.doc&&!this.loading&&this.load()}async load(){this.loading=!0,this.loadError="";try{const t=await p.resumeDefaults.get();this.doc=t,this.draft={...t.options}}catch(t){f(t)||(this.loadError=t instanceof Error?t.message:String(t))}finally{this.loading=!1}}get dirty(){return!!this.doc&&!Ps(this.draft,this.doc.options)}set(t,e){const s={...this.draft};e===void 0?delete s[t]:s[t]=e,this.draft=s,this.note="",this.saveError="",this.updateComplete.then(()=>A("settings:resume-defaults-changed"))}afterSave(t,e){const s=t?`${e} · ${t} resume${t===1?"":"s"} built before ${t===1?"is":"are"} out of date`:e;this.note=s,g.show({message:s,variant:"ok",key:"resume-defaults",...t?{action:{label:"Rebuild in Resumes",run:()=>location.hash="#resumes"}}:{}})}async save(){if(!(this.saving||!this.dirty)){this.saving=!0,this.saveError="",this.lastOp="save";try{const t=await p.resumeDefaults.save(Ds(this.draft));this.doc&&(this.doc={...this.doc,options:t.options,stale:t.stale}),this.draft={...t.options},this.afterSave(t.stale,"Resume defaults saved"),this.updateComplete.then(()=>A("settings:resume-defaults-saved"))}catch(t){this.saveError=t instanceof Error?t.message:String(t)}finally{this.saving=!1}}}async reset(){if(!this.saving){this.saving=!0,this.saveError="",this.lastOp="reset";try{const t=await p.resumeDefaults.reset();this.doc&&(this.doc={...this.doc,options:t.options,stale:t.stale}),this.draft={},this.confirmReset=!1,this.afterSave(t.stale,"Resume defaults reset: everything is automatic again"),await this.updateComplete,this.querySelector("#h-rd")?.focus()}catch(t){this.saveError=t instanceof Error?t.message:String(t)}finally{this.saving=!1}}}renderSections(t){const e=t.profile.sections,s=Os.filter(i=>e[i]);return r`<fieldset class="rd-group" data-testid="rd-sections">
      <legend class="field-label">Sections to include</legend>
      <p class="hint">
        Only the sections your profile has.<hud-info-tip
          label="About sections"
          text="Only the sections your profile has. A resume keeps at least one of Experience, Projects, Skills or Education."
        ></hud-info-tip>
      </p>
      ${s.map(i=>{const a=this.draft.sections?.[i]!==!1,o=a&&!Is(this.draft.sections,i,e);return r`<sl-switch
          data-testid="rd-section-${i}"
          .checked=${L(a)}
          ?disabled=${o||this.saving}
          @sl-change=${n=>this.set("sections",qs(this.draft.sections,i,n.currentTarget.checked))}
          >${js[i]}${o?r`<span slot="help-text">The last content section stays on: a resume needs content.</span>`:d}</sl-switch
        >`})}
    </fieldset>`}renderLinks(t){if(!t.profile.links.length)return d;const e=new Set(this.draft.hidden_links??[]);return r`<fieldset class="rd-group" data-testid="rd-links">
      <legend class="field-label">Contact links on the resume</legend>
      ${t.profile.links.map(s=>r`<sl-checkbox
          data-testid="rd-link"
          data-label=${s.label}
          .checked=${L(!e.has(s.label))}
          ?disabled=${this.saving}
          @sl-change=${i=>{const a=i.currentTarget.checked,o=new Set(e);a?o.delete(s.label):o.add(s.label),this.set("hidden_links",o.size?[...o]:void 0)}}
          >${s.label}</sl-checkbox
        >`)}
    </fieldset>`}render(){if(!this.active)return d;const t=this.doc;if(!t&&this.loadError)return r`<section class="panel" aria-labelledby="h-rd" data-testid="rd-panel">
        <h2 id="h-rd">Resume defaults</h2>
        <hud-error variant="block" data-testid="rd-load-error" heading="Couldn't load your resume defaults" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>
      </section>`;if(!t)return r`<section class="panel" aria-labelledby="h-rd" data-testid="rd-panel" aria-busy="true">
        <h2 id="h-rd">Resume defaults</h2>
        <p class="hint" role="status"><span class="spin" aria-hidden="true"></span>Loading your resume defaults…</p>
      </section>`;const e=this.draft.pages??it,s=this.draft.headline?t.profile.headlines.indexOf(this.draft.headline):-1,i=this.draft.summary?t.profile.summaries.indexOf(this.draft.summary):-1;return r`<section class="panel resume-defaults" aria-labelledby="h-rd" data-testid="rd-panel">
      <h2 id="h-rd" tabindex="-1">Resume defaults</h2>
      <p class="hint" data-testid="rd-help">
        <strong>What this changes:</strong> every resume without its own options.<hud-info-tip
          label="About Resume defaults"
          text="What this changes: how every resume without its own options is built: a new resume, Rebuild, Rebuild all and batches. Resumes built before are marked “Profile changed” so you can rebuild them. A page limit only leaves out whole lower-relevance bullets and projects; nothing is shortened or made up."
        ></hud-info-tip>
      </p>
      <sl-radio-group
        size="small"
        label="Page limit"
        name="rd-pages"
        data-testid="rd-pages"
        data-tutorial="rd-pages"
        .value=${L(String(e))}
        @sl-change=${a=>{const o=a.target.value;this.set("pages",o===it?void 0:o==="fit"?"fit":Number(o))}}
      >
        <sl-radio-button value=${it}>Profile's (${t.profile.page_default} ${t.profile.page_default===1?"page":"pages"})</sl-radio-button>
        <sl-radio-button value="1">1 page</sl-radio-button>
        <sl-radio-button value="2">2 pages</sl-radio-button>
        <sl-radio-button value="fit">Fit content</sl-radio-button>
      </sl-radio-group>
      <div class="rd-row">
        <sl-select
          size="small"
          hoist
          label="Headline"
          data-testid="rd-headline"
          .value=${L(s>=0?`h${s}`:it)}
          @sl-change=${a=>{const o=a.target.value;this.set("headline",o===it?void 0:t.profile.headlines[Number(o.slice(1))])}}
        >
          <sl-option value=${it}>Pick automatically for each job</sl-option>
          ${t.profile.headlines.map((a,o)=>r`<sl-option value="h${o}">${fe(a)}</sl-option>`)}
        </sl-select>
        <sl-select
          size="small"
          hoist
          label="Summary"
          data-testid="rd-summary"
          .value=${L(i>=0?`s${i}`:it)}
          @sl-change=${a=>{const o=a.target.value;this.set("summary",o===it?void 0:t.profile.summaries[Number(o.slice(1))])}}
        >
          <sl-option value=${it}>Pick automatically for each job</sl-option>
          ${t.profile.summaries.map((a,o)=>r`<sl-option value="s${o}" title=${a}>${fe(a)}</sl-option>`)}
        </sl-select>
      </div>
      ${this.renderSections(t)} ${this.renderLinks(t)}
      ${this.saveError?r`<hud-error variant="banner" data-testid="rd-error" heading=${this.lastOp==="reset"?"Couldn't reset your resume defaults":"Couldn't save your resume defaults"} message=${this.saveError} @hud-retry=${()=>{this.lastOp==="reset"?this.reset():this.save()}} @hud-dismiss=${()=>this.saveError=""}></hud-error>`:d}
      <div class="actions">
        <button type="button" class="btn primary" data-testid="rd-save" data-tutorial="rd-save" ?disabled=${!this.dirty||this.saving} aria-busy=${this.saving?"true":"false"} @click=${()=>{this.save()}}>
          ${this.saving?r`<span class="spin" aria-hidden="true"></span>Saving…`:"Save defaults"}
        </button>
        ${this.confirmReset?r`<span class="rd-confirm" role="group" aria-label="Reset to defaults?">
              <span class="note">Make every option automatic again?</span>
              <button type="button" class="btn sm warning solid" data-testid="rd-reset-confirm" ?disabled=${this.saving} @click=${()=>{this.reset()}}><sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Reset</button>
              <button
                type="button"
                class="btn sm ghost"
                data-testid="rd-reset-keep"
                @click=${async()=>{this.confirmReset=!1,await this.updateComplete,this.querySelector('[data-testid="rd-reset"]')?.focus()}}
              >
                Keep
              </button>
            </span>`:r`<button
              type="button"
              class="btn sm warning"
              data-testid="rd-reset"
              ?disabled=${this.saving||!t.options||!Object.keys(t.options).length}
              @click=${async()=>{this.confirmReset=!0,await this.updateComplete,this.querySelector('[data-testid="rd-reset-keep"]')?.focus()}}
            >
              <sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Reset to defaults
            </button>`}
        <span class="note" data-testid="rd-state">${this.dirty?"Unsaved changes":Bs(t.options)==="Uses your defaults"?"Everything is automatic":"Saved"}</span>
      </div>
      <p class="note" data-testid="rd-note" role="status">${this.note}</p>
    </section>`}};Q([R({type:Boolean})],K.prototype,"active",2);Q([l()],K.prototype,"doc",2);Q([l()],K.prototype,"draft",2);Q([l()],K.prototype,"loading",2);Q([l()],K.prototype,"loadError",2);Q([l()],K.prototype,"saving",2);Q([l()],K.prototype,"saveError",2);Q([l()],K.prototype,"confirmReset",2);Q([l()],K.prototype,"note",2);Q([l()],K.prototype,"lastOp",2);K=Q([$("hud-settings-resume-defaults")],K);var ti=Object.defineProperty,ei=Object.getOwnPropertyDescriptor,ot=(t,e,s,i)=>{for(var a=i>1?void 0:i?ei(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&ti(e,s,a),a};const Wt=5,Kt=60,si=3e4;let Z=class extends x{constructor(){super(...arguments),this.s=null,this.saving="",this.intervalErr="",this.thresholdErr="",this.loadErr="",this.now=Date.now(),this.needs=0,this.ready=!0,this.check=new qe(this,"Check now"),this.timer=null,this.offSandbox=null,this.gone=!1}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),this.offSandbox=X(()=>{this.load()}),this.timer=setInterval(()=>{this.now=Date.now(),document.visibilityState==="visible"&&this.load()},si),this.load()}disconnectedCallback(){super.disconnectedCallback(),this.offSandbox?.(),this.timer&&clearInterval(this.timer)}async load(){try{const t=await Ut.overview();this.s=t.settings,this.needs=t.needs_you??0,this.ready=t.agent_ready!==!1,this.now=Date.now(),this.loadErr="",this.gone=!1}catch(t){if(f(t))return;t instanceof ct&&t.status===404?(this.gone=!0,this.s=null):this.loadErr=t instanceof Error?t.message:String(t)}}async save(t,e){if(!this.saving){this.saving=e;try{const s=await Ut.saveSettings(t);this.s=s.settings,g.show({message:`${e} saved`,variant:"ok",key:"gmail-tracking"})}catch(s){if(f(s))return;g.show({message:`Not saved: ${s instanceof Error?s.message:String(s)}`,variant:"error",key:"gmail-tracking",action:{label:"Retry",run:()=>{this.save(t,e)}}}),this.load()}finally{this.saving=""}}}onInterval(t){const e=Number(t.value);if(t.value.trim()===""||!Number.isInteger(e)||e<Wt||e>Kt){this.intervalErr=`A whole number of minutes, ${Wt} to ${Kt}.`;return}this.intervalErr="",e!==this.s?.interval_min&&this.save({interval_min:e},"Check interval")}onThreshold(t){this.thresholdErr=ls(t.value);const e=Number(t.value)/100;!this.thresholdErr&&e!==this.s?.ai_match_threshold&&this.save({ai_match_threshold:e},"Move at")}runCheck(){this.check.run(async t=>{const e=await Ut.check({signal:t}),s=ds(e);return g.show({message:s,variant:e.moved||e.needs_you?"ok":"info",key:"gmail-tracking-check"}),y(s),await this.load(),at(rt.appsChanged),at(rt.notificationsRefresh),e})}render(){if(this.gone)return d;const t=this.s;if(!t)return this.loadErr?r`<p class="hint" role="alert" data-testid="tracking-load-error">Mission updates: ${this.loadErr} <button type="button" class="btn sm" @click=${()=>{this.load()}}>Retry</button></p>`:r`<p class="hint" role="status">Loading mission updates…</p>`;const e=!!this.saving,s=this.check.busy||t.running;return r`<div class="tracking" role="group" aria-labelledby="h-tracking" data-testid="gmail-tracking">
      <h3 id="h-tracking" class="sub-head">Mission updates</h3>
      <div class="switch-row">
        <label class="switch" data-testid="tracking-switch">
          <input
            type="checkbox"
            role="switch"
            data-testid="tracking-switch-input"
            .checked=${t.enabled}
            ?disabled=${e||!t.gmail_connected}
            aria-describedby="tracking-status"
            @change=${i=>{this.save({enabled:i.target.checked},"Mission updates")}}
          />
          <span>Update missions from Gmail</span>
        </label>
        <hud-info-tip
          data-testid="tracking-tip"
          label="About updating missions from Gmail"
          text="The AI agent reads every new inbox email: the sender's domain, the subject and the start of the body, with addresses, numbers and links hidden. It moves a mission when it is sure and the email names it: to Applied, Interview, Rejected or Offer, each with Undo. Everything else waits for you. Every decision and its reason is in Inbox's log. Mail stays unread and untouched."
        ></hud-info-tip>
      </div>
      <div class="field tracking-interval">
        <label class="field-label" for="tracking-interval">Check every (minutes)</label>
        <input
          id="tracking-interval"
          class="field-input"
          data-testid="tracking-interval"
          type="number"
          inputmode="numeric"
          min=${Wt}
          max=${Kt}
          step="1"
          .value=${String(t.interval_min)}
          ?disabled=${e||!t.enabled}
          aria-invalid=${this.intervalErr?"true":"false"}
          aria-describedby=${this.intervalErr?"tracking-interval-err":d}
          @change=${i=>this.onInterval(i.target)}
          @keydown=${i=>{i.key==="Enter"&&(i.preventDefault(),this.onInterval(i.target))}}
        />
        ${this.intervalErr?r`<p class="field-error" id="tracking-interval-err" data-testid="tracking-interval-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.intervalErr}</p>`:d}
      </div>
      <div class="switch-row">
        <label class="ai-at" for="tracking-threshold">Move at</label>
        <input
          id="tracking-threshold"
          class="field-input"
          data-testid="tracking-threshold"
          type="number"
          inputmode="numeric"
          min="50"
          max="99"
          step="1"
          .value=${String(Math.round((t.ai_match_threshold??.8)*100))}
          ?disabled=${e||!t.enabled}
          aria-invalid=${this.thresholdErr?"true":"false"}
          aria-describedby=${this.thresholdErr?"tracking-threshold-err":d}
          @change=${i=>this.onThreshold(i.target)}
          @keydown=${i=>{i.key==="Enter"&&(i.preventDefault(),this.onThreshold(i.target))}}
        /><span aria-hidden="true">%</span>
        <hud-info-tip
          label="About Move at"
          text="The agent moves a mission only when it is at least this sure and the email names the mission. Less sure, the email needs you; from 40% its mission is pre-selected in Add to mission."
        ></hud-info-tip>
        ${this.thresholdErr?r`<p class="field-error" id="tracking-threshold-err" data-testid="tracking-threshold-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.thresholdErr}</p>`:d}
      </div>
      ${this.ready?d:r`<p class="hint" data-testid="tracking-ai-off">Emails wait until AI is on. <a href=${cs}>AI settings</a></p>`}
      <p class="state-sub ${t.last_error?"fail":""}" id="tracking-status" data-testid="tracking-status" role="status">${s?"Checking…":hs(t,this.now,this.needs)}</p>
      <div class="actions">
        ${Ms(this.check,{testid:"tracking-check",label:"Check now",busyLabel:"Checking…",icon:"arrow-clockwise",size:"sm",disabled:!t.gmail_connected,title:t.gmail_connected?"Check Gmail for application emails now":"Connect Gmail first",onRun:()=>this.runCheck()})}
        <a class="btn sm ghost" data-testid="tracking-see-emails" href="#inbox"><sl-icon name="inbox" aria-hidden="true"></sl-icon>See application emails</a>
      </div>
    </div>`}};ot([l()],Z.prototype,"s",2);ot([l()],Z.prototype,"saving",2);ot([l()],Z.prototype,"intervalErr",2);ot([l()],Z.prototype,"thresholdErr",2);ot([l()],Z.prototype,"loadErr",2);ot([l()],Z.prototype,"now",2);ot([l()],Z.prototype,"needs",2);ot([l()],Z.prototype,"ready",2);Z=ot([$("hud-gmail-tracking")],Z);const ii=3e3;function ai(t){const e=t.cli;return e.found?e.outdated?"Update Claude Code":e.signed_in?e.version?`Signed in · ${e.version}`:"Signed in":"Signed out":"Not found on this computer"}function ri(t){return[{value:"api",label:"API key",note:t.key.source==="env"?"Developer override":"",disabled:!1},{value:"claude-code",label:"Claude Code (your own install)",note:ai(t),disabled:!t.cli.found},{value:"off",label:"Off",note:"",disabled:!1}]}function oi(t){return t.provider==="api"?t.state==="invalid"?"On · API key · key stopped working":"On · API key":t.provider==="claude-code"?"On · Claude Code":"Off"}function ni(t){if(!t.stored||!t.last4)return null;const e=t.source==="env"?"developer override":"saved in keychain";return`Key ending …${t.last4} · ${e}${t.unchecked?" · not checked yet":""}`}function li(t){return t.key.stored?t.key.source==="env"?["check"]:["replace","check","remove"]:[]}const di={ok:{text:"Key works.",tone:"ok",invalid:!1,saveUnchecked:!1},invalid_key:{text:"Anthropic rejected this key. Check you copied all of it.",tone:"bad",invalid:!0,saveUnchecked:!1},no_credit:{text:"This key has no credit. Add credit in the Anthropic console.",tone:"bad",invalid:!1,saveUnchecked:!1},rate_limited:{text:"Anthropic is busy. Try again in a minute.",tone:"warn",invalid:!1,saveUnchecked:!1},offline:{text:"Can't reach Anthropic. Check your connection.",tone:"warn",invalid:!1,saveUnchecked:!0},timeout:{text:"Anthropic took too long to answer.",tone:"warn",invalid:!1,saveUnchecked:!0}};function Yt(t){return di[t]??{text:"Couldn't check the key.",tone:"bad",invalid:!1,saveUnchecked:!1}}const ci="AI stays on while a developer key is set.",hi={no_key:"Add a key first.",cli_missing:"Claude Code wasn't found on this computer.",cli_signed_out:"Claude Code is signed out. Open it, sign in, then try again.",cli_outdated:"Update Claude Code, then try again."};function ge(t,e="Couldn't switch the AI provider."){return hi[t]??e}const te=t=>`$${t.toFixed(2)}`;function ui(t,e){return!t||!e?null:!e.calls&&!t.calls?"No AI use this month.":`≈ ${te(t.api_usd_estimate)} today · ${te(e.api_usd_estimate)} this month`}function pi(t){const e=t?.as_of?` as of ${t.as_of}`:"",s=t?.cli_equivalent_usd?` Claude Code use this month would cost about ${te(t.cli_equivalent_usd)} on the API; it counts toward your Claude plan.`:"";return`An estimate from Anthropic's published prices${e}, from the tokens each call used. Your Anthropic bill is the real cost.${s}`}const mi=1,fi=1e4,gi="Enter an amount from 1 to 10,000 dollars, or leave it empty.";function yi(t){const e=t.trim();if(!e)return{value:null,error:""};const s=Number(e);return!/^\d+(\.\d{1,2})?$/.test(e)||!Number.isFinite(s)||s<mi||s>fi?{value:null,error:gi}:{value:s,error:""}}function ye(t){return t.replace(/\s+/g,"").replace(/^["'`]+|["'`]+$/g,"")}const ee={"claude-opus-5-5":"Claude Opus 5.5","claude-sonnet-5-5":"Claude Sonnet 5.5","claude-haiku-5-5":"Claude Haiku 5.5"},ae=[{value:"claude-opus-5-5",label:"Claude Opus 5.5 · default"},{value:"claude-sonnet-5-5",label:"Claude Sonnet 5.5"},{value:"claude-haiku-5-5",label:"Claude Haiku 5.5"}],vi=[{value:"",label:"Same as model"},...Object.entries(ee).map(([t,e])=>({value:t,label:e}))],bi="Cheaper models cost less per call.",$i="Model is used for everything you ask for: polish, letters, the assistant. Background tasks run on their own: reading Gmail emails, naming mission companies and ranking job search results. Sonnet and Haiku cost less per call than Opus; Opus is the default and gives the best results. Applies to your API key and to Claude Code.";function wi(t,e){return t==="model"?`Model saved: ${ee[e]??e}.`:e?`Background tasks now use ${ee[e]??e}.`:"Background tasks now use the same model."}function ki(t){return`Not saved (${t}). Your previous choice is kept; pick again to retry.`}const ve=t=>typeof t=="string"&&ae.some(e=>e.value===t);function be(t){const e=t&&typeof t=="object"?t:{};return{model:ve(e.model)?e.model:ae[0].value,background_model:ve(e.background_model)?e.background_model:""}}const $e={get:async t=>be(await qt("GET","/api/ai/settings",void 0,t)),set:async(t,e,s)=>be(await qt("PUT","/api/ai/settings",{[t]:t==="background_model"&&!e?null:e},s))};var xi=Object.defineProperty,Ei=Object.getOwnPropertyDescriptor,vt=(t,e,s,i)=>{for(var a=i>1?void 0:i?Ei(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&xi(e,s,a),a};const Si=Y`
  hud-ai-models {
    display: block;
    margin: var(--sp-3) 0;
  }
  hud-ai-models .ai-models-row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--sp-2) var(--sp-4);
  }
  hud-ai-models .ai-models-row .field {
    flex: 1 1 12rem;
    min-inline-size: 0;
    margin: 0;
    align-content: start;
  }
  hud-ai-models .ai-models-pick {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-2);
  }
  hud-ai-models select.field-input {
    flex: 1 1 10rem;
    min-inline-size: 0;
    max-inline-size: 100%;
    min-block-size: var(--target-min);
  }
  hud-ai-models .ai-models-note {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  hud-ai-models .ai-models-note.ok {
    color: var(--ok);
  }
`,Vt={model:"ai-model",background_model:"ai-background-model"},Ci={model:"Model",background_model:"Background tasks"};let ut=class extends x{constructor(){super(...arguments),this.models=null,this.loadError="",this.busy="",this.pending="",this.savedField="",this.errors={model:"",background_model:""},this.epoch=0,this.offSandbox=null}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),this.load(),this.offSandbox=X(()=>{this.epoch++,this.busy="",this.load()})}disconnectedCallback(){super.disconnectedCallback(),this.epoch++,this.offSandbox?.()}async load(){const t=++this.epoch;this.loadError="";try{const e=await $e.get();if(t!==this.epoch)return;this.models=e}catch(e){if(t!==this.epoch||f(e))return;this.loadError=e instanceof Error?e.message:String(e)}}async retry(){await this.load(),await this.updateComplete,this.querySelector("#ai-model")?.focus()}async save(t,e){const s=e.target,i=this.models;if(!i||this.busy){this.busy&&y("Wait for the model to finish saving, then pick again."),this.requestUpdate();return}const a=s.value;if(a===i[t])return;const o=this.epoch;this.busy=t,this.pending=a,this.savedField="",this.errors={...this.errors,[t]:""};try{const n=await $e.set(t,a);if(o!==this.epoch)return;this.models=n,this.savedField=t,y(wi(t,n[t]))}catch(n){if(o!==this.epoch||f(n))return;this.errors={...this.errors,[t]:ki(n instanceof Error?n.message:String(n))}}finally{o===this.epoch&&(this.busy="",this.pending="")}}current(t,e){return this.busy===t?this.pending:e[t]}updated(){const t=this.models;if(t)for(const e of Object.keys(Vt)){const s=this.querySelector(`#${Vt[e]}`),i=this.current(e,t);s&&s.value!==i&&(s.value=i)}}renderField(t,e,s){const i=Vt[t],a=this.errors[t],o=this.busy===t,n=this.current(t,s);return r`<div class="field">
      <label class="field-label" for=${i}>${Ci[t]}</label>
      <div class="ai-models-pick">
        <select
          id=${i}
          class="field-input"
          data-testid=${i}
          aria-busy=${o?"true":"false"}
          aria-disabled=${this.busy&&!o?"true":d}
          aria-invalid=${a?"true":"false"}
          aria-describedby="ai-models-help${a?` ${i}-err`:""}"
          @change=${c=>{this.save(t,c)}}
        >
          ${e.map(c=>r`<option value=${c.value} ?selected=${c.value===n}>${c.label}</option>`)}
        </select>
        ${o?r`<span class="ai-models-note" data-testid="${i}-saving"><span class="spin" aria-hidden="true"></span>Saving…</span>`:this.savedField===t&&!a?r`<span class="ai-models-note ok" data-testid="${i}-saved"><sl-icon name="check-circle" aria-hidden="true"></sl-icon>Saved</span>`:d}
      </div>
      ${a?r`<p class="field-error" id="${i}-err" data-testid="${i}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${a}</p>`:d}
    </div>`}render(){const t=this.models;return this.loadError&&!t?r`<div data-testid="ai-models">
        <p class="field-error" data-testid="ai-models-error" role="alert">
          <sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Couldn't load the model choice (${this.loadError}).
          <button type="button" class="btn sm" data-testid="ai-models-retry" @click=${()=>{this.retry()}}>Retry</button>
        </p>
      </div>`:t?r`<div data-testid="ai-models" aria-busy=${this.busy?"true":"false"}>
      <div class="ai-models-row">${this.renderField("model",ae,t)} ${this.renderField("background_model",vi,t)}</div>
      <p class="field-help" id="ai-models-help">${bi}<hud-info-tip label="About the models" text=${$i}></hud-info-tip></p>
    </div>`:r`<p class="ai-models-note" data-testid="ai-models-loading" aria-busy="true"><span class="spin" aria-hidden="true"></span>Loading the models…</p>`}};vt([l()],ut.prototype,"models",2);vt([l()],ut.prototype,"loadError",2);vt([l()],ut.prototype,"busy",2);vt([l()],ut.prototype,"pending",2);vt([l()],ut.prototype,"savedField",2);vt([l()],ut.prototype,"errors",2);ut=vt([$("hud-ai-models")],ut);var _i=Object.defineProperty,Ai=Object.getOwnPropertyDescriptor,C=(t,e,s,i)=>{for(var a=i>1?void 0:i?Ai(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&_i(e,s,a),a};const Ti=Y`
  hud-settings-ai {
    display: block;
  }
  hud-settings-ai .ai-provider {
    margin: 0 0 var(--sp-3);
    padding: 0;
    border: 0;
    display: grid;
    gap: var(--sp-1);
  }
  hud-settings-ai .ai-provider legend {
    padding: 0;
    margin-bottom: var(--sp-1);
    font-weight: var(--fw-strong);
  }
  hud-settings-ai .ai-option {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-2);
    min-block-size: var(--target-min);
  }
  hud-settings-ai .ai-option label {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    min-block-size: var(--target-min);
    cursor: pointer;
  }
  hud-settings-ai .ai-option input[type='radio'] {
    inline-size: 1.1rem;
    block-size: 1.1rem;
    margin: 0;
    accent-color: var(--accent);
  }
  hud-settings-ai .ai-option input:disabled + span {
    color: var(--muted);
  }
  hud-settings-ai .ai-note {
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  hud-settings-ai .ai-key-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    font-variant-numeric: tabular-nums;
  }
  hud-settings-ai .ai-key-input {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
  }
  hud-settings-ai .ai-key-input .field-input {
    flex: 1;
    min-inline-size: 0;
    font-family: var(--mono);
  }
  hud-settings-ai .ai-result {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    margin: var(--sp-1) 0 0;
    font-size: var(--fs-sm);
  }
  hud-settings-ai .ai-result.ok {
    color: var(--ok);
  }
  hud-settings-ai .ai-result.warn {
    color: var(--warn);
  }
  hud-settings-ai .ai-result.bad {
    color: var(--bad);
  }
  hud-settings-ai .ai-elapsed {
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }
  hud-settings-ai .ai-cap {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }
  hud-settings-ai .ai-cap .field-input {
    inline-size: 8rem;
  }
  hud-settings-ai .ai-cap-unit {
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  hud-settings-ai .ai-cost {
    margin: var(--sp-3) 0 var(--sp-2);
    font-variant-numeric: tabular-nums;
  }
`,Ri=8e3,Pi=250,Di={api:"your API key","claude-code":"Claude Code",off:""},Oi=t=>t==="ok"?"check-circle":"exclamation-triangle";let k=class extends x{constructor(){super(...arguments),this.active=!1,this.loadError="",this.today=null,this.month=null,this.usageError=!1,this.switching="",this.providerError="",this.pendingApi=!1,this.replacing=!1,this.show=!1,this.keyErr="",this.checking=!1,this.elapsed=0,this.result=null,this.saving=!1,this.armed=!1,this.removing=!1,this.capErr="",this.ai=new ft(this,ce),this.epoch=0,this.checkCtrl=null,this.ticker=null,this.disarmTimer=null,this.offSandbox=null}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),this.offSandbox=X(()=>{this.epoch++,this.reset(),this.active&&this.load()})}disconnectedCallback(){super.disconnectedCallback(),this.offSandbox?.(),this.reset()}willUpdate(t){t.has("active")&&this.active&&this.load()}reset(){this.checkCtrl?.abort(),this.stopTicker(),this.disarm(),this.checking=!1,this.result=null,this.keyErr="",this.providerError="",this.pendingApi=!1,this.replacing=!1,this.show=!1,this.capErr="",this.today=this.month=null}get status(){return this.ai.value??null}async load(){const t=this.epoch;this.loadError="";try{await Gt()}catch(e){if(t!==this.epoch||f(e))return;this.loadError=e instanceof Error?e.message:String(e);return}t===this.epoch&&this.loadUsage()}async loadUsage(){const t=this.epoch;try{const[e,s]=await Promise.all([wt.usage("today"),wt.usage("month")]);if(t!==this.epoch)return;this.today=e,this.month=s,this.usageError=!1}catch(e){if(t!==this.epoch||f(e))return;this.usageError=!0}}input(t){return this.querySelector(`#${t}`)}async focusKey(){await this.updateComplete;const t=this.input("ai-key");t?.focus(),t?.scrollIntoView?.({block:"nearest"})}async pick(t){const e=t.target,s=e.value,i=this.status;if(!i||this.switching||this.saving||this.removing){this.requestUpdate();return}if(this.providerError="",s==="api"&&!(i.api_ready??i.key.stored)&&!us()){this.pendingApi=!0,y("Paste your Anthropic API key, then save it."),await this.focusKey();return}if(this.pendingApi=!1,s===i.provider)return;const a=this.epoch,o=document.activeElement===e||this.contains(document.activeElement);this.switching=s;try{const n=await ps(s);if(a!==this.epoch)return;if(ce.set(n),n.provider!==s){this.providerError=s==="off"?ci:ge("no_key"),s==="api"&&(this.pendingApi=!0,this.focusKey());return}const c=s==="off"?"AI is off.":`AI is on, using ${Di[s]}.`;g.show({message:c,variant:"ok",key:"ai"}),this.loadUsage()}catch(n){if(a!==this.epoch||f(n))return;const c=he(n);this.providerError=ge(c,n instanceof Error?`Couldn't switch: ${n.message}`:void 0),c==="no_key"&&(this.pendingApi=!0,this.focusKey())}finally{a===this.epoch&&(this.switching="",o&&this.updateComplete.then(()=>{const n=document.activeElement;n&&n!==document.body&&this.contains(n)||this.querySelector('input[name="ai-provider"]:checked')?.focus()}))}}startTicker(){const t=Date.now();this.elapsed=0,this.ticker=setInterval(()=>this.elapsed=Date.now()-t,Pi)}stopTicker(){this.ticker&&clearInterval(this.ticker),this.ticker=null}async check(t){if(this.checking||this.saving)return;const e=t?ye(this.input("ai-key")?.value??""):null;if(t&&!e){this.keyErr="Paste your API key first.",await this.focusKey();return}const s=this.epoch,i=new AbortController;this.checkCtrl=i,this.checking=!0,this.result=null,this.keyErr="",this.startTicker();try{const a=await wt.checkKey(e,{signal:i.signal});if(s!==this.epoch||i!==this.checkCtrl)return;const o=Yt(a.code);o.invalid&&t?(this.keyErr=o.text,this.focusKey()):this.result=o}catch(a){if(s!==this.epoch)return;this.result=f(a)||i.signal.aborted?{text:"Check cancelled.",tone:"warn",invalid:!1,saveUnchecked:!1}:{text:`Couldn't check the key: ${a instanceof Error?a.message:String(a)}`,tone:"bad",invalid:!1,saveUnchecked:!1}}finally{i===this.checkCtrl&&(this.checkCtrl=null,this.stopTicker(),this.checking=!1)}}cancelCheck(){this.checkCtrl?.abort(),this.updateComplete.then(()=>this.querySelector('[data-testid="ai-key-check"]')?.focus())}async save(t){if(t?.preventDefault(),this.saving||this.checking)return;const e=ye(this.input("ai-key")?.value??"");if(!e){this.keyErr="Paste your API key first.",await this.focusKey();return}const s=this.epoch;this.saving=!0,this.keyErr="",this.result=null;try{const i=await wt.saveKey(e);if(s!==this.epoch)return;const a=this.input("ai-key");if(a&&(a.value=""),this.replacing=!1,this.pendingApi=!1,this.show=!1,await Gt(),s!==this.epoch)return;this.result=i.unchecked?{text:`Saved without checking. ${Yt(i.check).text}`,tone:"warn",invalid:!1,saveUnchecked:!0}:{text:"Key saved. AI uses your API key.",tone:"ok",invalid:!1,saveUnchecked:!1},g.show({message:"API key saved in your keychain",variant:"ok",key:"ai"}),this.loadUsage(),await this.updateComplete,this.querySelector('[data-testid="ai-key-replace"]')?.focus()}catch(i){if(s!==this.epoch||f(i))return;const a=he(i),o=Yt(a);o.invalid||!a?(this.keyErr=a?o.text:`Not saved: ${i instanceof Error?i.message:String(i)}`,this.focusKey()):this.result={...o,text:`Not saved. ${o.text}`}}finally{s===this.epoch&&(this.saving=!1)}}disarm(){this.disarmTimer&&clearTimeout(this.disarmTimer),this.disarmTimer=null,this.armed=!1}async removeKey(){if(this.removing)return;if(!this.armed){this.armed=!0,y("Press again to remove the API key"),this.disarmTimer=setTimeout(()=>this.disarm(),Ri);return}this.disarm();const t=this.epoch;this.removing=!0,this.result=null;try{if(await wt.removeKey(),t!==this.epoch)return;await Gt(),g.show({message:"API key removed from your keychain",variant:"ok",key:"ai"}),await this.updateComplete,this.querySelector("#ai-key")?.focus()}catch(e){if(t!==this.epoch||f(e))return;this.result={text:`Not removed: ${e instanceof Error?e.message:String(e)}`,tone:"bad",invalid:!1,saveUnchecked:!1}}finally{t===this.epoch&&(this.removing=!1)}}savedCap(){return this.month?.cap??this.today?.cap??null}async commitCap(t){const{value:e,error:s}=yi(t.value);if(this.capErr=s,s||e===this.savedCap())return;const i=this.epoch;try{if(await wt.setCap(e),i!==this.epoch)return;const a=o=>o&&{...o,cap:e};this.today=a(this.today),this.month=a(this.month),g.show({message:e===null?"Monthly AI limit removed":"Monthly AI limit saved",variant:"ok",key:"ai"})}catch(a){if(i!==this.epoch||f(a))return;this.capErr=`Not saved: ${a instanceof Error?a.message:String(a)}`}}revertCap(t){const e=this.savedCap();t.value=e===null?"":String(e),this.capErr=""}renderProvider(t,e=!1){const s=this.switching||(this.pendingApi?"api":t.provider),i=e||!!this.switching||this.saving||this.removing;return r`<fieldset class="ai-provider" aria-busy=${this.switching?"true":"false"} aria-describedby=${this.providerError?"ai-provider-err":d}>
        <legend>Provider</legend>
        ${ri(t).map(a=>r`<div class="ai-option">
            <label>
              <input
                type="radio"
                name="ai-provider"
                data-testid="ai-provider-${a.value}"
                .value=${a.value}
                .checked=${L(s===a.value)}
                ?disabled=${a.disabled||e}
                aria-disabled=${i?"true":d}
                aria-describedby=${a.note?`ai-note-${a.value}`:d}
                @change=${o=>{this.pick(o)}}
              /><span>${a.label}</span>
            </label>
            ${a.note?r`<span class="ai-note" id="ai-note-${a.value}">${a.note}</span>`:d}
            ${a.value==="api"?r`<hud-info-tip label="About the API key" text="Recommended. Your key is kept in your system keychain and sent only to Anthropic. You pay Anthropic for what you use."></hud-info-tip>`:a.value==="claude-code"?r`<hud-info-tip label="About Claude Code" text="The app runs your own Claude Code install with no tools. Its use counts toward your Claude plan under Anthropic's terms."></hud-info-tip>`:d}
            ${this.switching===a.value?r`<span class="ai-note"><span class="spin" aria-hidden="true"></span>Switching…</span>`:d}
          </div>`)}
      </fieldset>
      ${this.providerError?r`<p class="field-error" id="ai-provider-err" data-testid="ai-provider-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.providerError}</p>`:d}`}renderCheckButton(t){return r`<button
        type="button"
        class="btn sm"
        data-testid="ai-key-check"
        aria-busy=${this.checking?"true":"false"}
        aria-disabled=${this.saving?"true":"false"}
        @click=${()=>{this.check(t)}}
      >
        ${this.checking?r`<span class="spin" aria-hidden="true"></span>Checking…`:t?"Check key":"Check"}
      </button>
      ${this.checking&&this.elapsed>=1e3?r`<span class="ai-elapsed" data-testid="ai-check-elapsed" role="timer" aria-label="Elapsed">${Re(this.elapsed)}</span>`:d}
      ${this.checking&&this.elapsed>=ii?r`<button type="button" class="btn sm ghost" data-testid="ai-check-cancel" aria-label="Cancel the key check" @click=${()=>this.cancelCheck()}>Cancel</button>`:d}`}renderKey(t){const e=ni(t.key),s=li(t),i=!e||this.replacing,a=this.keyErr;return r`<div class="ai-key">
      ${e&&!this.replacing?r`<div class="ai-key-row">
            <span data-testid="ai-key-row">${e}${t.key.source==="env"?r`<hud-info-tip label="For developers" text=${ms}></hud-info-tip>`:d}</span>
            <span class="actions">
              ${s.includes("replace")?r`<button type="button" class="btn sm" data-testid="ai-key-replace" @click=${()=>(this.replacing=!0,this.result=null,void this.focusKey())}>Replace</button>`:d}
              ${s.includes("check")?this.renderCheckButton(!1):d}
              ${s.includes("remove")?r`<button
                    type="button"
                    class="btn sm danger ${this.armed?"armed":""}"
                    data-testid="ai-key-remove"
                    aria-label=${this.armed?"Confirm: remove the API key":"Remove the API key"}
                    aria-busy=${this.removing?"true":"false"}
                    @click=${()=>{this.removeKey()}}
                    @blur=${()=>this.disarm()}
                    @keydown=${o=>{o.key==="Escape"&&this.armed&&(o.stopPropagation(),this.disarm(),y("Remove cancelled"))}}
                  >
                    ${this.removing?r`<span class="spin" aria-hidden="true"></span>Removing…`:this.armed?"Remove?":"Remove"}
                  </button>`:d}
            </span>
          </div>`:d}
      ${i?r`<form autocomplete="off" novalidate @submit=${o=>{this.save(o)}}>
            <div class="field">
              <label class="field-label" for="ai-key">Anthropic API key</label>
              <div class="ai-key-input">
                <input
                  id="ai-key"
                  class="field-input"
                  data-testid="ai-key"
                  type=${this.show?"text":"password"}
                  autocomplete="off"
                  spellcheck="false"
                  placeholder="sk-ant-…"
                  aria-invalid=${a?"true":"false"}
                  aria-describedby="ai-key-help${a?" ai-key-err":""}"
                  @input=${()=>{this.keyErr&&(this.keyErr="")}}
                />
                <button type="button" class="btn sm ghost" data-testid="ai-key-show" aria-pressed=${this.show?"true":"false"} aria-controls="ai-key" @click=${()=>this.show=!this.show}>Show</button>
              </div>
              <p class="field-help" id="ai-key-help">
                From the Anthropic console. Kept in your keychain.<hud-info-tip
                  label="About API keys"
                  text="Create a key at console.anthropic.com → API keys, then paste it here. Check key asks Anthropic whether it works and spends no tokens. Only its last four characters are shown again."
                ></hud-info-tip>
              </p>
              ${a?r`<p class="field-error" id="ai-key-err" data-testid="ai-key-err" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${a}</p>`:d}
            </div>
            <div class="actions">
              ${this.renderCheckButton(!0)}
              <button type="submit" class="btn primary sm" data-testid="ai-key-save" aria-busy=${this.saving?"true":"false"} aria-disabled=${this.checking?"true":"false"}>
                ${this.saving?r`<span class="spin" aria-hidden="true"></span>Saving…`:"Save key"}
              </button>
              ${this.replacing?r`<button type="button" class="btn sm ghost" data-testid="ai-key-cancel-replace" @click=${()=>(this.replacing=!1,this.keyErr="")}>Keep the current key</button>`:d}
            </div>
          </form>`:d}
      <p class="ai-result ${this.result?.tone??""}" data-testid="ai-check-result" role="status" ?hidden=${!this.result}>
        ${this.result?r`<sl-icon name=${Oi(this.result.tone)} aria-hidden="true"></sl-icon>${this.result.text}`:d}
      </p>
    </div>`}renderCost(){const t=ui(this.today,this.month);return this.usageError?r`<p class="hint ai-cost" data-testid="ai-cost">Cost estimate unavailable right now.</p>`:t?r`<p class="ai-cost" data-testid="ai-cost">${t} <span class="ai-note">(estimate)</span><hud-info-tip label="About the cost estimate" text=${pi(this.month)}></hud-info-tip></p>`:r`<p class="hint ai-cost" data-testid="ai-cost-loading"><span class="spin" aria-hidden="true"></span>Loading the cost…</p>`}renderCap(){const t=this.savedCap(),e=this.capErr;return r`<div class="field">
      <label class="field-label" for="ai-cap">Monthly AI limit <span class="opt">(optional)</span></label>
      <div class="ai-cap">
        <span aria-hidden="true">$</span>
        <input
          id="ai-cap"
          class="field-input"
          data-testid="ai-cap"
          type="text"
          inputmode="decimal"
          .value=${L(t===null?"":String(t))}
          ?disabled=${!this.month}
          aria-invalid=${e?"true":"false"}
          aria-describedby="ai-cap-unit ai-cap-help${e?" ai-cap-err":""}"
          @blur=${s=>{this.commitCap(s.target)}}
          @keydown=${s=>{const i=s.target;s.key==="Enter"?(s.preventDefault(),this.commitCap(i)):s.key==="Escape"&&e&&(s.stopPropagation(),this.revertCap(i))}}
        />
        <span class="ai-cap-unit" id="ai-cap-unit" data-testid="ai-cap-unit">USD a month</span>
      </div>
      <p class="field-help" id="ai-cap-help">e.g. 10. At the limit, background AI pauses.</p>
      ${e?r`<p class="field-error" id="ai-cap-err" data-testid="ai-cap-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${e}</p>`:d}
    </div>`}renderBody(t){if(t.provider==="tutorial")return r`${this.renderProvider(t,!0)}
        <p class="hint" data-testid="claude-tutorial-note">In a tutorial nothing is connected: Claude is only called after you turn AI on here for real.</p>
        <div class="state" data-tutorial="connections-claude-status" data-testid="claude-demo-state">
          <span class="dot on" aria-hidden="true"></span>Demo AI for this tutorial: its replies are canned, nothing is sent to Claude
        </div>`;const e=t.provider!=="off";return r`<div class="state" data-testid="ai-status" data-tutorial="connections-claude-status" role="status">
        <span class="dot ${e?"on":""}" aria-hidden="true"></span>${oi(t)}
      </div>
      ${this.renderProvider(t)} ${this.renderKey(t)} ${e&&!this.switching?r`<hud-ai-models></hud-ai-models>`:d} ${this.renderCost()} ${this.renderCap()}`}render(){const t=this.status;return r`<section class="panel" data-testid="settings-ai" aria-labelledby="h-ai" aria-busy=${!t&&!this.loadError?"true":"false"}>
      <h2 id="h-ai">AI</h2>
      <p class="hint" data-testid="ai-hint">
        Polish, ranking, letters and the assistant use it.<hud-info-tip
          label="About AI"
          text="Use your own Anthropic API key (recommended), or your own Claude Code install. Off: every AI action says so and everything else works by hand. Only the text you act on is sent to Claude."
        ></hud-info-tip>
      </p>
      ${this.loadError&&!t?r`<hud-error variant="block" heading="Couldn't load the AI settings" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`:t?this.renderBody(t):r`<hud-state kind="loading" heading="Checking AI…"></hud-state>`}
    </section>`}};C([R({type:Boolean})],k.prototype,"active",2);C([l()],k.prototype,"loadError",2);C([l()],k.prototype,"today",2);C([l()],k.prototype,"month",2);C([l()],k.prototype,"usageError",2);C([l()],k.prototype,"switching",2);C([l()],k.prototype,"providerError",2);C([l()],k.prototype,"pendingApi",2);C([l()],k.prototype,"replacing",2);C([l()],k.prototype,"show",2);C([l()],k.prototype,"keyErr",2);C([l()],k.prototype,"checking",2);C([l()],k.prototype,"elapsed",2);C([l()],k.prototype,"result",2);C([l()],k.prototype,"saving",2);C([l()],k.prototype,"armed",2);C([l()],k.prototype,"removing",2);C([l()],k.prototype,"capErr",2);k=C([$("hud-settings-ai")],k);var Ii=Object.defineProperty,ji=Object.getOwnPropertyDescriptor,V=(t,e,s,i)=>{for(var a=i>1?void 0:i?ji(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Ii(e,s,a),a};const qi="(tutorial: disabled)",Bi=8e3,Li=700,Be={daily_cap:{min:1,max:100,id:"cap",what:"The daily send cap"},follow_up_days:{min:0,max:30,id:"fdays",what:"The follow-up delay"}};function we(t,e){const{min:s,max:i,what:a}=Be[t],o=Number(e);return e.trim()===""||!Number.isInteger(o)||o<s||o>i?`${a} is a whole number from ${s} to ${i}.`:""}let G=class extends x{constructor(){super(...arguments),this.active=!1,this.fromOutreach=!1,this.mail=null,this.mailError="",this.mailBusy="",this.mailFailed=null,this.armed=!1,this.testStep="signing_in",this.testResult=null,this.connectHelp="",this.fieldErr={},this.mailTimers={},this.disarmTimer=null,this.acct=new ft(this,Te),this.tutorial=new ft(this,W.active),this.offSandbox=null,this.keptAside=null,this.pendingFields=null,this.epoch=0,this.mailIsReal=!1,this.runTest=async t=>{this.testStep="signing_in";const e=await _s({},{signal:t,onStep:s=>this.testStep=s});return this.testResult=e,e}}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),this.offSandbox=X(t=>{const e=["gmail-email","gmail-name","gmail-password"];t&&!this.keptAside&&this.querySelector("#gmail-email")&&(this.keptAside=Object.fromEntries(e.map(s=>[s,this.querySelector(`#${s}`)?.value??""]))),t||(this.pendingFields=this.keptAside,this.keptAside=null),this.disarm(),this.mailFailed=null,this.fieldErr={};for(const s of Object.values(this.mailTimers))clearTimeout(s);this.mailTimers={},this.epoch++,this.mail=null,this.mailIsReal=!1,this.mailError="",this.mailBusy="";for(const s of e){const i=this.querySelector(`#${s}`);i&&(i.value="")}this.active&&this.loadMail()})}disconnectedCallback(){super.disconnectedCallback(),this.offSandbox?.(),this.disarm();for(const t of Object.values(this.mailTimers))clearTimeout(t);this.mailTimers={}}willUpdate(t){t.has("active")&&this.active&&this.loadMail()}updated(){const t=this.querySelector("#gmail-email"),e=this.querySelector("#gmail-name");if(this.pendingFields&&t&&!W.active.get()){for(const[i,a]of Object.entries(this.pendingFields)){const o=this.querySelector(`#${i}`);o&&(o.value=a)}this.pendingFields=null}const s=this.acct.value;s&&t&&!t.value&&(t.value=s.email),s&&e&&!e.value&&(e.value=s.name)}async loadMail(){const t=this.epoch,e=W.active.get();try{const s=await p.outreach.overview();if(t!==this.epoch||e!==W.active.get())return;this.mail=s,this.mailIsReal=!e,this.mailError=""}catch(s){if(t!==this.epoch||f(s))return;this.mailError=s instanceof Error?s.message:String(s)}}canDisconnect(){return this.mail?.settings.configured?W.active.get()?!this.mailIsReal:this.mailIsReal:!1}async focusGmail(){for(let t=0;t<50;t++){await this.updateComplete;const e=this.querySelector('#gmail-email, [data-testid="gmail-disconnect"]');if(e){e.scrollIntoView({block:"nearest"}),e.focus(),e instanceof HTMLInputElement&&e.select();return}if(this.mailError)return;await new Promise(s=>setTimeout(s,100))}}val(t){return this.querySelector(`#${t}`)?.value??""}async connectMail(t){if(t?.preventDefault(),this.mailBusy||W.active.get())return;const e=this.val("gmail-email").trim(),s=this.val("gmail-password").replace(/\s+/g,""),i={};if(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)||(i["gmail-email"]="Enter the Gmail address you send from."),s||(i["gmail-password"]="Paste the 16-character Google app password."),this.fieldErr=i,i["gmail-email"]||i["gmail-password"]){await this.updateComplete,this.querySelector(i["gmail-email"]?"#gmail-email":"#gmail-password")?.focus();return}this.mailBusy="Connecting…",this.mailFailed=null;try{await p.outreach.connectMail({email:e,from_name:this.val("gmail-name").trim(),app_password:this.val("gmail-password")}),g.show({message:"Gmail connected",variant:"ok",key:"gmail"}),this.testResult=null,await this.loadMail(),at(rt.refresh)}catch(a){a instanceof ct&&a.kind==="http"&&a.status>=400&&a.status<500?(this.connectHelp=typeof a.body?.help=="string"?a.body.help:"",this.fieldErr={"gmail-password":a.message},await this.updateComplete,this.querySelector("#gmail-password")?.focus()):this.mailFailed={message:`Gmail is not connected: ${a instanceof Error?a.message:String(a)}`,retry:()=>{this.connectMail()}}}finally{this.mailBusy=""}}renderTest(t){const e=As(this.testResult,this.mail?.settings.last_test),s=Ts(e);return r`<div class="gmail-test">
      <hud-busy-button
        data-testid="gmail-test"
        size="sm"
        icon="plug"
        label="Test connection"
        busy-label=${Rs[this.testStep]}
        cancellable
        ?disabled=${t||!this.mailIsReal||!!this.mailBusy}
        .action=${this.runTest}
      ></hud-busy-button>
      <hud-info-tip label="About the test" text="Signs in to Gmail and checks that sending would work. Nothing is sent and nothing is saved."></hud-info-tip>
      <p class="state-sub ${e&&!e.ok?"fail":""}" data-testid="gmail-test-status" role="status">${s?r`<sl-icon name=${e?.ok?"check-circle":"exclamation-triangle"} aria-hidden="true"></sl-icon>${s}${e&&!e.ok&&e.help?r`<hud-info-tip data-testid="gmail-test-help" label="How to fix it" text=${e.help}></hud-info-tip>`:d}`:d}</p>
    </div>`}disarm(){this.disarmTimer&&clearTimeout(this.disarmTimer),this.disarmTimer=null,this.armed=!1}async disconnectMail(){if(this.mailBusy)return;if(!this.canDisconnect()){this.disarm(),this.loadMail();return}if(!this.armed){this.armed=!0,y("Press again to disconnect Gmail"),this.disarmTimer=setTimeout(()=>this.disarm(),Bi);return}this.disarm();const t=this.epoch;this.mailBusy="Disconnecting…",this.mailFailed=null;try{if(await p.outreach.disconnectMail(),t!==this.epoch)return;this.testResult=null,g.show({message:W.active.get()?"Tutorial: the demo Gmail is disconnected. Your real connection is untouched.":"Gmail disconnected; the app password was removed from your system keychain",variant:"ok",key:"gmail"}),await this.loadMail(),at(rt.refresh),await this.updateComplete,A("settings:gmail-disconnected")}catch(e){if(t!==this.epoch||f(e))return;this.mailFailed={message:`Gmail is still connected: ${e instanceof Error?e.message:String(e)}`,retry:()=>{this.disconnectMail()}}}finally{this.mailBusy=""}}onMailInput(t,e){clearTimeout(this.mailTimers[t]);const s=we(t,e.value);this.fieldErr={...this.fieldErr,[t]:s||void 0},!s&&(this.mailTimers[t]=setTimeout(()=>this.commitMail(t,e),Li))}commitMail(t,e){clearTimeout(this.mailTimers[t]),delete this.mailTimers[t];const s=we(t,e.value);this.fieldErr={...this.fieldErr,[t]:s||void 0};const i=this.mail?.settings[t];s||Number(e.value)===i||this.saveMailSetting(t,Number(e.value))}revertMail(t,e){clearTimeout(this.mailTimers[t]),delete this.mailTimers[t];const s=this.mail?.settings[t];s!==void 0&&(e.value=String(s)),this.fieldErr={...this.fieldErr,[t]:void 0}}mailField(t,e,s,i,a){const{min:o,max:n,id:c}=Be[t],h=this.fieldErr[t];return r`<div class="field">
      <label class="field-label" for=${c}>${e}</label>
      <input
        id=${c}
        class="field-input"
        data-tutorial=${i}
        type="number"
        inputmode="numeric"
        min=${o}
        max=${n}
        step="1"
        .value=${String(a)}
        aria-invalid=${h?"true":"false"}
        aria-describedby="${c}-help${h?` ${c}-err`:""}"
        @input=${u=>this.onMailInput(t,u.target)}
        @blur=${u=>this.commitMail(t,u.target)}
        @keydown=${u=>{const m=u.target;u.key==="Enter"?(u.preventDefault(),this.commitMail(t,m)):u.key==="Escape"&&(h||this.mailTimers[t])&&(u.stopPropagation(),this.revertMail(t,m))}}
      />
      <p class="field-help" id="${c}-help">${s}</p>
      ${h?r`<p class="field-error" id="${c}-err" data-testid="${c}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${h} Esc puts back ${this.mail?.settings[t]}.</p>`:d}
    </div>`}clearField(t){t==="gmail-password"&&(this.connectHelp=""),this.fieldErr[t]&&(this.fieldErr={...this.fieldErr,[t]:void 0})}gmailField(t,e,s){const i=this.fieldErr[t];return r`<div class="field">
      <label class="field-label" for=${t}>${e}</label>
      ${s}
      ${i?r`<p class="field-error" id="${t}-err" data-testid="${t}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${i}${t==="gmail-password"&&this.connectHelp?r`<hud-info-tip data-testid="gmail-connect-help" label="How to fix it" text=${this.connectHelp}></hud-info-tip>`:d}</p>`:d}
    </div>`}async saveMailSetting(t,e){this.mailFailed=null;try{await p.outreach.mailSettings({[t]:e}),g.show({message:t==="daily_cap"?"Daily send cap saved":"Follow-up delay saved",variant:"ok",key:"gmail"}),await this.loadMail(),await this.updateComplete,A("settings:mail-saved")}catch(s){if(f(s))return;this.mailFailed={message:`Not saved: ${s instanceof Error?s.message:String(s)}`,retry:()=>{this.saveMailSetting(t,e)}}}}renderGmail(){const t=this.tutorial.value,e=this.mail,s=e?.settings;return r`<section class="panel" aria-labelledby="h-gmail">
      <h2 id="h-gmail">Gmail <span class="tag" id="sent-today">${s?s.configured?`${e?.sent_today??0}/${s.daily_cap} sent in 24h`:"not connected":""}</span></h2>
      ${this.fromOutreach?r`<p class="hint">Outreach and Inbox send and read mail through this connection. <a class="btn sm" data-testid="gmail-back-outreach" href="#outreach"><sl-icon name="arrow-left" aria-hidden="true"></sl-icon>Back to Outreach</a></p>`:d}
      ${this.mailError&&!e?r`<hud-error variant="block" heading="Couldn't load the Gmail settings" message=${this.mailError} @hud-retry=${()=>{this.loadMail()}}></hud-error>`:d}
      ${s?.configured?r`<div class="state-row">
              <div class="state">
                <span class="dot on" aria-hidden="true"></span>
                <div class="state-text">
                  <span data-testid="gmail-status">Connected as ${s.email}${s.from_name?` (sending as ${s.from_name})`:""}</span>
                  <span class="state-sub ${s.last_error?"fail":""}" data-testid="gmail-inbox-status">${s.last_error?`Last inbox check failed: ${s.last_error}`:s.last_check_ms?`Inbox last checked ${Bt(s.last_check_ms)}.`:"Inbox not checked yet."}</span>
                </div>
              </div>
              <button
                type="button"
                class="btn sm danger ${this.armed?"armed":""}"
                data-testid="gmail-disconnect"
                data-tutorial="connections-disconnect"
                aria-label=${this.armed?"Confirm: disconnect Gmail":"Disconnect Gmail"}
                aria-busy=${this.mailBusy?"true":"false"}
                ?disabled=${!!this.mailBusy}
                @click=${()=>{this.disconnectMail()}}
                @blur=${()=>this.disarm()}
                @keydown=${i=>{i.key==="Escape"&&this.armed&&(i.stopPropagation(),this.disarm(),y("Disconnect cancelled"))}}
              >
                ${this.mailBusy?r`<span class="spin" aria-hidden="true"></span>${this.mailBusy}`:this.armed?"Disconnect?":"Disconnect"}
              </button>
            </div>
            ${this.renderTest(t)}
            <div class="field-row mail-fields">
              ${this.mailField("daily_cap","Daily send cap","Emails a day, 1 to 100. Saved as you change it.","connections-cap",s.daily_cap)}
              ${this.mailField("follow_up_days","Follow up after (days)","Days without a reply, 0 to 30 (0: never suggest). Saved as you change it.","connections-follow-up",s.follow_up_days)}
            </div>
            ${this.mailIsReal&&!t?r`<hud-gmail-tracking></hud-gmail-tracking>`:d}`:e?r`<form autocomplete="off" novalidate @submit=${i=>{this.connectMail(i)}}>
              <p class="hint" data-testid="gmail-hint">
                Use a Google <b>app password</b> (Security → 2-Step Verification → App passwords).<hud-info-tip
                  label="About app passwords"
                  text="Use a Google app password (Google Account → Security → 2-Step Verification → App passwords). It is kept in your system keychain and never shown again. Nothing is sent without your confirmation."
                ></hud-info-tip>
              </p>
              <p class="hint">Nothing is sent without your confirmation.</p>
              ${this.gmailField("gmail-email","Gmail address",r`<input id="gmail-email" class="field-input" type="email" data-testid="gmail-email" data-tutorial="connections-gmail-email" placeholder="you@gmail.com" autocomplete="username" aria-invalid=${this.fieldErr["gmail-email"]?"true":"false"} aria-describedby=${this.fieldErr["gmail-email"]?"gmail-email-err":d} @input=${()=>this.clearField("gmail-email")} />`)}
              <div class="field">
                <label class="field-label" for="gmail-name">Send as (name) <span class="opt">(optional)</span></label>
                <input id="gmail-name" class="field-input" data-testid="gmail-name" placeholder="Your name" />
              </div>
              ${this.gmailField("gmail-password","App password",r`<input id="gmail-password" class="field-input" type="password" data-testid="gmail-password" placeholder="xxxx xxxx xxxx xxxx" autocomplete="current-password" aria-invalid=${this.fieldErr["gmail-password"]?"true":"false"} aria-describedby="gmail-password-help${this.fieldErr["gmail-password"]?" gmail-password-err":""}" @input=${()=>this.clearField("gmail-password")} />
                  <p class="field-help" id="gmail-password-help">16 letters from Google; spaces are fine.</p>`)}
              <div class="actions">
                <button
                  type="submit"
                  class="btn primary"
                  data-testid="gmail-connect"
                  data-tutorial="connections-gmail-connect"
                  aria-describedby=${t?"gmail-tutorial-note":d}
                  aria-busy=${this.mailBusy?"true":"false"}
                  ?disabled=${!!this.mailBusy||t}
                >
                  ${this.mailBusy?r`<span class="spin" aria-hidden="true"></span>${this.mailBusy}`:t?`Connect Gmail ${qi}`:"Connect Gmail"}
                </button>
              </div>
              ${t?r`<p class="hint" id="gmail-tutorial-note" data-testid="gmail-tutorial-note">In a tutorial Gmail is never connected: nothing is checked with Google and no password is stored.</p>`:d}
            </form>`:this.mailError?d:r`<hud-state kind="loading" heading="Loading the Gmail settings…"></hud-state>`}
      ${this.mailFailed?r`<hud-error class="panel-banner" variant="banner" no-dismiss data-testid="gmail-error" heading=${this.mailFailed.message} @hud-retry=${()=>this.mailFailed?.retry()}></hud-error>`:d}
    </section>`}render(){return r`<div class="two">
      <div class="col"><hud-settings-ai .active=${this.active}></hud-settings-ai></div>
      <div class="col">${this.renderGmail()}</div>
    </div>`}};V([R({type:Boolean})],G.prototype,"active",2);V([R({type:Boolean})],G.prototype,"fromOutreach",2);V([l()],G.prototype,"mail",2);V([l()],G.prototype,"mailError",2);V([l()],G.prototype,"mailBusy",2);V([l()],G.prototype,"mailFailed",2);V([l()],G.prototype,"armed",2);V([l()],G.prototype,"testStep",2);V([l()],G.prototype,"testResult",2);V([l()],G.prototype,"connectHelp",2);V([l()],G.prototype,"fieldErr",2);G=V([$("hud-settings-connections")],G);const Le={remote:"Remote",startup:"Startups",india:"India",web3:"Web3 and crypto","ai-data":"AI and data",language:"Languages and stacks",general:"General boards",security:"Security",design:"Design and games",regional:"Regional",freelance:"Freelance and talent networks",aggregator:"Aggregators and directories"},Jt=t=>Le[t]??t;function Ni(t,e,s,i){if(s&&!t.categories.includes(s)||i==="on"&&!t.enabled||i==="off"&&t.enabled)return!1;const a=e.trim().toLowerCase();if(!a)return!0;const o=[t.name,t.id,t.url,t.region,...t.categories.map(n=>`${n} ${Le[n]??""}`),t.note??""].join(" ").toLowerCase();return a.split(/\s+/).every(n=>o.includes(n))}function Mi(t,e,s){const i=new Map(e.map(a=>[a,[]]));for(const a of t){const o=s||a.categories[0]||"general";i.has(o)||i.set(o,[]),i.get(o)?.push(a)}return[...i].filter(([,a])=>a.length>0)}function Fi(t){return t.access==="feed"?["Feed","searched with your words"]:t.access==="search"?["Search link","opens with your query"]:["Link only","opens its home page"]}function Ui(t){try{const e=new URL(t);return(e.host+e.pathname).replace(/^www\./,"").replace(/\/$/,"")}catch{return t}}function Gi(t,e=Date.now()){if(t.access!=="feed")return null;const s=t.status;if(!s)return{text:"Not fetched yet: it is asked on your next search.",tone:"none"};if(s.ok)return{text:`Last fetch ${Bt(s.at_ms,e)}: ${N(s.count??0,"listing")}`,tone:"ok"};const i=s.error||"unknown error",a=i.length>120?`${i.slice(0,119)}…`:i,o={text:`Last fetch failed ${Bt(s.at_ms,e)}: ${a}`,tone:"fail"};return a!==i&&(o.full=i),o}function Et(t){const e=t.target;return e.dispatchEvent(new Event("input",{bubbles:!0,composed:!0})),String(e.value??"")}function zi(t){const e=Number(t);return t.trim()===""||!Number.isInteger(e)||e<0||e>100?"Enter a whole number from 0 to 100.":""}const Hi=Y`
  /* 24px targets for sl-switch and sl-select come from sl-parts (controlStyles). */
  /* p5-2: a column spaces its panels with its gap only (no extra panel margin on top). */
  .col > .panel + .panel {
    margin-top: 0;
  }
  /* p5-14: a banner inside a panel keeps its distance from what is above it. */
  .panel-banner,
  .panel > hud-error {
    display: block;
    margin-top: var(--sp-3);
  }
  .panel .alert > sl-icon {
    flex: none;
  }
  .tone-warn {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    margin: var(--sp-2) 0 0;
    color: var(--warn);
    font-size: var(--fs-sm);
  }
  .tone-warn > sl-icon {
    flex: none;
    margin-top: calc((1lh - 1em) / 2);
  }
  .field-error > sl-icon {
    flex: none;
  }
  .btn-group {
    display: inline-flex;
  }
  .btn-group > sl-tooltip:not(:last-child) .btn {
    border-start-end-radius: 0;
    border-end-end-radius: 0;
  }
  .btn-group > sl-tooltip:not(:first-child) .btn {
    border-inline-start-width: 0;
    border-start-start-radius: 0;
    border-end-start-radius: 0;
  }
  .btn-group .btn:focus-visible {
    position: relative;
    z-index: 1;
  }
`,Wi=Y`
  /* p6-13: search | category | show at desktop; search on its own row at 1024; one column at 390. */
  .portals-bar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 240px) auto;
    align-items: end;
    gap: var(--sp-3);
    margin-bottom: var(--sp-4);
  }
  .portals-bar > .field {
    margin: 0;
  }
  @media (max-width: 1279px) {
    .portals-bar {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .portals-bar > .portals-find {
      grid-column: 1 / -1;
    }
  }
  @media (max-width: 599px) {
    .portals-bar {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .portal-group + .portal-group {
    margin-top: var(--sp-4);
  }
  .portal-row {
    gap: var(--sp-2);
    padding: var(--sp-3);
  }
  /* As wide as its label, so the whole visible control (and only it) toggles. */
  .portal-switch {
    justify-self: start;
    margin: 0;
  }
  .portal-name {
    font-weight: var(--fw-strong);
  }
  .portal-access {
    color: var(--muted);
  }
  .portal-access hud-chip {
    --target-min: var(--sp-6);
  }
  .portal-meta {
    font-size: var(--fs-xs);
  }
  /* p6-12: a fetch status is information, muted; only a failure is coloured. */
  .portal-status,
  .portal-status.ok {
    color: var(--muted);
    font-size: var(--fs-xs);
  }
  .portal-status.fail {
    color: var(--bad);
  }
  .portal-note {
    font-size: var(--fs-xs);
  }
`,Ki=Y`
  .saved-row {
    gap: var(--sp-1);
    padding: var(--sp-3) var(--sp-4);
  }
  /* p6-11: the query and its switch head the row. q6-4: a long query wraps; the switch keeps its place. */
  .saved-head {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--sp-2) var(--sp-3);
    margin-bottom: var(--sp-1);
  }
  .saved-title {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .saved-switch {
    flex: none;
  }
  .saved-switch::part(label) {
    font-size: var(--fs-sm);
    color: var(--muted);
  }
  .saved-actions {
    margin-top: var(--sp-2);
  }
  .saved-run {
    min-width: calc(var(--sp-8) * 4);
    font-variant-numeric: tabular-nums;
  }
  .saved-actions .push {
    margin-inline-start: auto;
  }
  .saved-confirm-note {
    margin-inline-start: auto;
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  .saved-confirm-note + .push {
    margin-inline-start: 0;
  }
  /* p6-9: one control height in the edit row; the error under it, full width. */
  .saved-edit {
    display: grid;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    padding: var(--sp-3);
    border: var(--border);
    border-radius: var(--radius);
    background: var(--panel-2);
  }
  .saved-edit-fields {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--sp-3);
  }
  .saved-edit-fields > sl-select {
    flex: 0 1 200px;
    min-width: 160px;
  }
  .saved-edit-fields > .field {
    flex: 0 1 200px;
    min-width: 160px;
  }
  .saved-edit-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .saved-edit-error {
    align-items: flex-start;
  }
  /* q6-5: "Notify at score" is labelled like the sl-select beside it (sl-parts form-control-label). */
  .saved-edit .saved-min {
    gap: 0;
  }
  .saved-edit .saved-min > .field-label {
    margin-bottom: var(--sp-1);
    line-height: var(--lh);
  }
  .saved-edit .saved-min > .field-help {
    margin-top: var(--sp-1);
  }
  /* q6-4: at 390 Run now, Edit and Delete share one row. */
  @media (max-width: 599px) {
    .saved-row {
      padding: var(--sp-3);
    }
    .saved-run {
      min-width: 0;
    }
    .saved-actions {
      gap: var(--sp-1);
    }
  }
`,Yi=Y`
  /* Go to item: an outline for 2 s, not a colour change alone. */
  .pitem.improve-target {
    box-shadow: var(--focus-ring-inset);
    border-radius: var(--radius);
  }
  /* remove-ask-claude-entry-points: the item the assistant works on (focused or clicked) has an
     accent bar at its start, not a colour change alone. */
  .pitem.selected {
    box-shadow: inset 3px 0 0 var(--accent);
    /* The bar sits in the gutter: the text keeps its place and its wrapping. */
    margin-left: calc(-1 * var(--sp-2));
    padding-left: var(--sp-2);
  }
  /* p5-1: Your links and resume, then a gap, then the profile toolbar. */
  .profile-bar {
    margin-top: var(--sp-4);
  }
  /* p5-7: a role or project is a subhead (h3), its dates and stack muted beside it. */
  .panel h3.sub {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-1) var(--sp-2);
    margin: 0 0 var(--sp-1);
    color: var(--text);
    font-size: var(--fs-md);
    font-weight: var(--fw-strong);
    letter-spacing: normal;
    text-transform: none;
  }
  .sub-meta {
    color: var(--muted);
    font-size: var(--fs-sm);
    font-weight: var(--fw-regular);
  }
  .pempty {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  /* p5-9: one layout for every editable line: the text, then its toolbar under it. */
  .pitem,
  .pitem.bullet {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sp-2);
  }
  /* p5-3: no divider under the last line of a group. */
  .pitem:not(:has(~ .pitem)) {
    border-bottom: 0;
  }
  /* p5-6: pinned is the icon and the pressed Pin, not amber text. */
  .pitem.pinned .ptext {
    color: inherit;
  }
  .pin-mark {
    margin-inline-end: var(--sp-1);
    color: var(--accent);
    vertical-align: -0.1em;
  }
  /* p5-5: Pin / Pinned keep one width. */
  .pin-btn {
    min-width: calc(var(--sp-8) * 3);
  }
  .prio {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
  }
  .prio .prio-label {
    display: inline;
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: var(--fw-regular);
  }
  .pactions .prio input {
    width: calc(var(--sp-8) * 2);
    min-height: var(--ctl-sm);
    padding: 0 var(--sp-2);
  }
  /* q5-2: one stepper. The move arrows are the only buttons; Priority is typed (arrow keys still step). */
  .pactions .prio input {
    appearance: textfield;
  }
  .pactions .prio input::-webkit-inner-spin-button,
  .pactions .prio input::-webkit-outer-spin-button {
    appearance: none;
    margin: 0;
  }
  /* q5-1, q5-2: a bullet's toolbar is its tools, then Delete in its own cell on the first row. Priority
     and the move arrows are one group, so they wrap together (at 390: Edit and Pin, then the order). */
  .pitem.bullet .pactions {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--sp-1) var(--sp-2);
  }
  .ptools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    min-width: 0;
  }
  .porder {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
  }
  /* profile-entry-add-delete: a role, education entry or project heads its group with its heading
     and dates, then Edit, Move up, Move down and Delete (under the heading when narrow). */
  .pentry-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-1) var(--sp-3);
    margin-bottom: var(--sp-2);
  }
  .pentry-head .sub {
    flex: 1 1 16rem;
    min-width: 0;
    margin-bottom: 0;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .pentry-head .pactions {
    flex: 0 1 auto;
  }
  .pentry-head.arming .pactions > :not(hud-confirm-delete) {
    display: none;
  }
  .pentry.improve-target {
    box-shadow: var(--focus-ring-inset);
    border-radius: var(--radius);
    padding: var(--sp-2);
  }
  .pentry + .actions,
  .pempty + .actions {
    margin-top: var(--sp-2);
  }
  /* The entry form: labelled fields in a grid (one column when narrow); the bullet spans it. */
  .entry-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
    gap: var(--sp-3);
  }
  .entry-field {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }
  .entry-field.wide {
    grid-column: 1 / -1;
  }
  .entry-field .field-input {
    width: 100%;
  }
  .entry-field .present {
    font-size: var(--fs-sm);
    white-space: nowrap;
  }
  /* UX review: Start and End stay side by side (one column only when very narrow). */
  .entry-dates {
    grid-column: span 2;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
    gap: var(--sp-3);
    min-width: 0;
  }
  @media (max-width: 599px) {
    .entry-dates {
      grid-column: 1 / -1;
    }
  }
  /* UX review: an open entry form is a box, apart from the bullets around it. */
  .pitem.entry-form {
    padding: var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--panel-2);
  }
  /* UX review: an entry's heading reads above its bullets, and entries are set apart. */
  .pentry-head .sub {
    font-size: var(--fs-lg);
  }
  .pentry + .pentry {
    border-top: 1px solid var(--line);
    padding-top: var(--sp-4);
  }
  .panel > .actions:last-child {
    border-top: 1px dashed var(--line);
    padding-top: var(--sp-3);
    margin-top: var(--sp-3);
  }
  /* While Delete asks "Delete?", it has the toolbar row to itself: nothing wraps or jumps under it. */
  .pitem.arming .ptools {
    display: none;
  }
  .pitem.arming .pactions hud-confirm-delete {
    grid-column: 1 / -1;
    justify-self: end;
  }
  /* q5-4: the blank profile's stand-in text is a muted placeholder, with a tag saying so. */
  .ptext.is-template {
    color: var(--muted);
    font-style: italic;
  }
  .ptext .tpl-tag {
    margin-inline-start: var(--sp-2);
    font-style: normal;
    vertical-align: middle;
  }
  .pitem .field-error {
    margin: 0;
  }
  .pitem .editor {
    gap: var(--sp-2);
  }
  /* p5-21: at 390 the toolbar buttons share the row evenly. */
  @media (max-width: 599px) {
    .profile-bar > .btn {
      flex: 1 1 100%;
    }
  }
`,Vi=Y`
  /* p5-14, p5-16: the status (dot on its first line, inbox check under it) with Disconnect beside it. */
  .state-row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-2) var(--sp-3);
    margin-bottom: var(--sp-4);
  }
  .state {
    align-items: flex-start;
  }
  .state > .dot {
    flex: none;
    margin-top: calc((1lh - var(--sp-2)) / 2);
  }
  .state-row .state {
    flex: 1 1 240px;
    min-width: 0;
    margin: 0;
  }
  .state-text {
    display: grid;
    gap: var(--sp-1);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .state-sub {
    color: var(--muted);
    font-size: var(--fs-sm);
    /* no-hidden-text (D3): a long address or URL in a status line (a failed Gmail check) wraps. */
    overflow-wrap: anywhere;
  }
  .state-sub.fail {
    color: var(--bad);
  }
  .mail-fields {
    align-items: start;
  }
  /* desktop-first-run D5: Test connection and its last result (text plus an icon, never colour alone). */
  .gmail-test {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2) var(--sp-3);
    margin-bottom: var(--sp-4);
  }
  .gmail-test .state-sub {
    flex: 1 1 100%;
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    margin: 0;
    overflow-wrap: anywhere;
  }
  /* track-applications-from-gmail: Mission updates under a connected Gmail. */
  .tracking {
    display: grid;
    /* no-hidden-text (D3): the column never grows past the panel for an unbroken token. */
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sp-2);
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: var(--border);
  }
  .tracking .sub-head {
    margin: 0;
    font-size: var(--fs-sm);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
    color: var(--muted);
  }
  .tracking .switch-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .tracking .switch {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: var(--target-min);
    cursor: pointer;
  }
  .tracking .switch input {
    inline-size: var(--sp-4);
    block-size: var(--sp-4);
    accent-color: var(--accent);
  }
  .tracking .tracking-interval .field-input {
    max-inline-size: 10ch;
  }
  .tracking .ai-at {
    margin-inline-start: var(--sp-3);
  }
  .tracking #tracking-threshold {
    inline-size: 7ch;
    min-block-size: var(--target-min);
  }
  .tracking .switch-row .field-error {
    flex-basis: 100%;
    margin: 0;
  }
  .tracking .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
  }
`,Ji=[fs,gs,Hi,Wi,Ki,Yi,Vi],Xi={"india-product":"India product","india-fintech":"India fintech","india-saas":"India SaaS","india-services":"India IT services","global-india-office":"Global, India office","remote-first":"Remote-first",devtools:"Developer tools",ai:"AI",web3:"Web3",other:"Added by you"},se=t=>Xi[t]??t;function Qi(t,e,s,i){if(s&&t.category!==s||i==="on"&&!t.enabled||i==="paused"&&t.enabled||i==="failing"&&!(t.status==="failing"||t.status==="gone"))return!1;const a=e.trim().toLowerCase();if(!a)return!0;const o=[t.name,t.slug,t.ats,t.ats_label,t.region,t.category,se(t.category)].join(" ").toLowerCase();return a.split(/\s+/).every(n=>o.includes(n))}function Zi(t,e){const s=new Map(e.map(i=>[i,[]]));for(const i of t)s.has(i.category)||s.set(i.category,[]),s.get(i.category).push(i);return[...s].filter(([,i])=>i.length>0).map(([i,a])=>[i,[...a].sort((o,n)=>o.name.localeCompare(n.name,void 0,{sensitivity:"base"}))])}function Ne(t,e=Date.now()){const s=Math.max(0,(e-t)/1e3);return s<60?"just now":s<3600?`${Math.floor(s/60)} min ago`:s<86400?`${Math.floor(s/3600)} h ago`:`${Math.floor(s/86400)} d ago`}function ta(t,e=Date.now()){const s=Math.max(0,(t-e)/1e3);return s<3600?`in ${Math.max(1,Math.round(s/60))} min`:s<86400?`in ${Math.round(s/3600)} h`:`in ${Math.round(s/86400)} d`}const ea=90;function ke(t,e=Date.now()){if(!t.enabled||t.status==="paused")return{text:"Paused",tone:"none"};const s=t.last_fetch;if(t.status==="gone")return{text:"Gone: the board no longer answers",tone:"fail",...s?.error?{full:s.error}:{}};if(t.status==="failing"){const o=s?.error||"no answer",n=t.retry_at_ms?` · next try ${ta(t.retry_at_ms,e)}`:"",c="Failing: ",h=ea-c.length-n.length,u=o.length>h?`${o.slice(0,h-1)}…`:o;return{text:`${c}${u}${n}`,tone:"fail",...u!==o?{full:o}:{}}}const i=N(t.open_count,"open role");if(t.status==="suspect")return{text:`${i} · held back: most roles vanished at once`,tone:"warn"};if(!s)return{text:"Not fetched yet",tone:"none"};const a=s.status==="304"?"unchanged":"fetched";return{text:`${i} · ${a} ${Ne(s.at_ms,e)}`,tone:"ok"}}function sa(t,e=Date.now()){const s=Math.max(0,Math.floor((e-t.started_ms)/1e3)),i=`${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`;return`${t.done} of ${N(t.total,"board")} · ${i}`}function xe(t,e=Date.now()){if(!t)return"Never refreshed";const s=t.status==="cancelled"?"Cancelled":t.status==="failed"?"Refresh failed":"Refreshed",i=Object.keys(t.errors??{}).length,a=[`${t.new_count} new`];return t.closed_count&&a.push(`${t.closed_count} closed`),i&&a.push(`${i} failed`),`${s} ${Ne(t.finished_ms??t.started_ms,e)}: ${a.join(", ")}`}function ia(t){const e=`${t.name} on ${t.ats_label}`;return typeof t.open_roles=="number"?`${e} · ${N(t.open_roles,"open role")}`:e}var aa=Object.defineProperty,ra=Object.getOwnPropertyDescriptor,b=(t,e,s,i)=>{for(var a=i>1?void 0:i?ra(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&aa(e,s,a),a};const kt="all",oa=120,Ee=800,na="Each company’s whole board is read from its public job-board API (Greenhouse, Lever, Ashby, Workable or SmartRecruiters): only the board name is sent, never your search, place or profile. Its open roles join your Jobs results. The starter list was checked by hand; add any other company by name or careers link.",la="Refresh asks every switched-on board once, one request per second per job site, and unchanged boards answer in a few bytes. A role missing from its board twice in a row is closed and leaves your results. A board that fails waits longer before the next try (up to a day).",H=t=>t instanceof Error?t.message:String(t);let v=class extends x{constructor(){super(...arguments),this.active=!1,this.items=null,this.categories=[],this.loadError="",this.needle="",this.cat="",this.show="",this.busy=new Map,this.errors=new Map,this.restoring=!1,this.addText="",this.addError="",this.finding=!1,this.saving=!1,this.candidate=null,this.already=null,this.progress=null,this.cancelling=!1,this.lastRun=null,this.live="",this.interval=null,this.intervalBusy=!1,this.intervalError="",this.searchTimer=null,this.pollTimer=null}createRenderRoot(){return this}disconnectedCallback(){super.disconnectedCallback(),this.stopPoll(),this.searchTimer&&clearTimeout(this.searchTimer)}willUpdate(t){t.has("active")&&this.active&&this.load()}async loadInterval(){try{this.interval=(await p.jobsIndex.settings()).interval_hours}catch{this.interval=null}}async saveInterval(t){if(!Number.isInteger(t)||t===this.interval)return;const e=this.interval;this.interval=t,this.intervalBusy=!0,this.intervalError="";try{await p.jobsIndex.saveSettings({interval_hours:t}),this.say(`The index refreshes every ${t} h.`)}catch(s){this.interval=e,this.intervalError=H(s)}finally{this.intervalBusy=!1}}async load(){this.loadInterval();try{const t=await p.companies.list();this.items=t.companies,this.categories=t.categories??[],this.lastRun=t.last_run??this.lastRun,this.loadError="",t.refresh&&!this.pollTimer&&(this.progress=t.refresh,this.schedulePoll())}catch(t){if(f(t))return;this.loadError=H(t)}}say(t){this.live="",setTimeout(()=>this.live=t,30)}replace(t){this.items=(this.items??[]).map(e=>e.id===t.id?t:e)}setBusy(t,e,s="Saving…"){const i=new Map(this.busy);e?i.set(t,s):i.delete(t),this.busy=i}setError(t,e){const s=new Map(this.errors);e?s.set(t,e):s.delete(t),this.errors=s}row(t){return this.querySelector(`[data-testid="company-row"][data-company-id="${t}"]`)}async setEnabled(t,e){if(this.busy.has(t.id))return;this.setBusy(t.id,!0),this.setError(t.id,null);let s=!1;try{const a=await p.companies.setEnabled(t.id,{enabled:e});this.replace(a.company),this.say(`${t.name} ${e?"is on: fetched on the next refresh":"is paused: its roles leave your results"}.`)}catch(a){s=!0,this.setError(t.id,{heading:"Not saved",message:H(a),retry:()=>{this.setEnabled(t,e)}}),this.say(`${t.name} was not saved: ${H(a)}`)}finally{this.setBusy(t.id,!1)}await this.updateComplete;const i=this.row(t.id);s&&i?.querySelector('[data-testid="company-error"]')?.focusRetry?.()}async removeCompany(t){if(!this.busy.has(t.id)){this.setBusy(t.id,!0),this.setError(t.id,null);try{const e=await p.companies.remove(t.id);this.items=(this.items??[]).filter(i=>i.id!==t.id);const s=e.undo??{id:t.id};g.show({message:`Removed ${t.name}`,variant:"info",key:`company-removed-${t.id}`,action:{label:"Undo",run:()=>{this.restore(t,s)}}}),this.say(`Removed ${t.name}. Undo is on the message at the bottom.`),await this.updateComplete,this.querySelector("#company-add")?.focus()}catch(e){this.setError(t.id,{heading:"Not removed",message:H(e),retry:()=>{this.removeCompany(t)}})}finally{this.setBusy(t.id,!1)}}}async restore(t,e={}){if(!this.restoring){this.restoring=!0;try{await p.companies.restore(t.id,e),g.show({message:`${t.name} is back`,variant:"ok",key:`company-removed-${t.id}`}),this.say(`${t.name} is back in your list.`),await this.load()}catch(s){g.show({message:`${t.name} was not restored: ${H(s)}`,variant:"error",key:`company-removed-${t.id}`,action:{label:"Retry",run:()=>{this.restore(t,e)}}})}finally{this.restoring=!1}}}async retry(t){if(this.busy.has(t.id))return;this.setBusy(t.id,!0,"Checking the board…"),this.setError(t.id,null);let e=!1;try{const a=(await p.companies.retry(t.id)).company;this.replace(a),this.say(`${t.name}: ${ke(a).text}`)}catch(i){e=!0,this.setError(t.id,{heading:"The board didn't answer",message:H(i),retry:()=>{this.retry(t)}})}finally{this.setBusy(t.id,!1)}await this.updateComplete;const s=this.row(t.id);e?s?.querySelector('[data-testid="company-error"]')?.focusRetry?.():s?.querySelector('[data-testid="company-retry"], [data-testid="company-remove"]')?.focus()}async restoreSeed(){try{const t=await p.companies.restoreSeed();g.show({message:`${N(t.restored,"starter company","starter companies")} back`,variant:"ok",key:"companies-seed"}),await this.load()}catch(t){g.show({message:`The starter list was not restored: ${H(t)}`,variant:"error",key:"companies-seed"})}}async find(t){if(t?.preventDefault(),this.finding||this.saving)return;const e=this.addText.trim();if(this.candidate=null,this.already=null,!e){this.addError="Type a company name, its careers link or ats:slug.",this.querySelector("#company-add")?.focus();return}this.addError="",this.finding=!0;try{const s=await p.companies.resolve({input:e});this.candidate=s.candidate,this.already=s.already??null,await this.updateComplete;const i=this.querySelector('[data-testid="company-confirm"]');(i?.querySelector('[data-testid="company-confirm-add"], [data-testid="company-confirm-restore"]')??i)?.focus()}catch(s){this.addError=H(s),await this.updateComplete,this.querySelector("#company-add")?.focus()}finally{this.finding=!1}}cancelAdd(){this.candidate=null,this.already=null,this.updateComplete.then(()=>this.querySelector("#company-add")?.focus())}async confirmAdd(){const t=this.candidate;if(!(!t||this.saving)){this.saving=!0;try{await p.companies.add({ats:t.ats,slug:t.slug,name:t.name}),g.show({message:`Added ${t.name}: fetched on the next refresh`,variant:"ok",key:"company-added"}),this.say(`Added ${t.name}.`),this.candidate=null,this.already=null,this.addText="";const e=this.querySelector("#company-add");e&&(e.value=""),await this.load(),await this.updateComplete,e?.focus()}catch(e){this.addError=H(e)}finally{this.saving=!1}}}stopPoll(){this.pollTimer&&clearTimeout(this.pollTimer),this.pollTimer=null}schedulePoll(t=Ee){this.stopPoll(),this.pollTimer=setTimeout(()=>{this.poll()},t)}async poll(){this.pollTimer=null;try{const t=await p.jobsIndex.status();if(t.running&&t.progress){this.progress=t.progress,this.cancelling=t.cancelling,this.schedulePoll();return}this.progress=null,this.cancelling=!1,this.lastRun=t.last_run??this.lastRun,this.lastRun&&this.say(xe(this.lastRun)),await this.load()}catch(t){if(f(t))return;this.schedulePoll(Ee*3)}}async refresh(){if(!this.progress)try{const t=await p.jobsIndex.refresh();this.progress=t.progress??{total:0,done:0,started_ms:Date.now(),new:0,closed:0,errors:0},this.say(t.joined?"A refresh is already running: showing it.":"Refreshing your companies."),this.schedulePoll(150)}catch(t){g.show({message:`Refresh didn't start: ${H(t)}`,variant:"error",key:"companies-refresh"})}}async cancel(){this.cancelling=!0;try{await p.jobsIndex.cancel(),this.say("Stopping after the boards in flight. Everything fetched so far is kept.")}catch(t){this.cancelling=!1,g.show({message:`Couldn't cancel: ${H(t)}`,variant:"error",key:"companies-refresh"})}}onSearch(t){const e=t.target.value;this.searchTimer&&clearTimeout(this.searchTimer),this.searchTimer=setTimeout(()=>this.needle=e,oa)}clearFilters(){this.needle="",this.cat="",this.show="";const t=this.querySelector("#companies-search");t&&(t.value="")}renderRow(t){const e=this.busy.get(t.id),s=e!==void 0,i=this.errors.get(t.id),a=ke(t),o=t.status==="failing"||t.status==="gone",n=r`<div class="portal-status ${a.tone}" data-testid="company-status" tabindex=${a.full?"0":d}>${a.text}</div>`;return r`<div class="portal-row company-row ${t.enabled?"on":""}" data-testid="company-row" data-slug=${t.slug} data-company-id=${String(t.id)} aria-busy=${s?"true":"false"}>
      <sl-switch class="portal-switch" data-testid="company-switch" .checked=${L(!!t.enabled)} ?disabled=${s} @sl-change=${c=>{this.setEnabled(t,c.target.checked)}}
        ><span class="portal-name">${t.name}</span><span class="sr-only">, ${t.enabled?"fetched":"paused"}</span></sl-switch
      >
      <div class="portal-access">
        <hud-chip tone="neutral">${t.ats_label||t.ats}</hud-chip>
        ${t.watched?r`<hud-chip tone="info">watched</hud-chip>`:d}
      </div>
      <div class="portal-meta">
        ${t.region?r`<span>${t.region}</span>`:d}
        ${t.board_url?r`<a href=${t.board_url} target="_blank" rel="noopener noreferrer" aria-label="Open the ${t.name} job board in a new tab"><span>Board</span> <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon></a>`:d}
      </div>
      ${a.full?r`<sl-tooltip content=${a.full}>${n}</sl-tooltip>`:n}
      ${s?r`<div class="portal-note" role="status"><span class="spin" aria-hidden="true"></span> ${e}</div>`:d}
      ${i?r`<hud-error variant="banner" no-dismiss data-testid="company-error" retry-testid="company-error-retry" heading=${i.heading} message=${i.message} @hud-retry=${()=>i.retry()}></hud-error>`:d}
      <div class="company-actions">
        ${o?r`<button type="button" class="btn sm" data-testid="company-retry" aria-label="Retry ${t.name}" ?disabled=${s} @click=${()=>{this.retry(t)}}>
              <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry
            </button>`:d}
        <button type="button" class="btn sm ghost danger" data-testid="company-remove" aria-label="Remove ${t.name}" ?disabled=${s} @click=${()=>{this.removeCompany(t)}}>
          <sl-icon name="trash3" aria-hidden="true"></sl-icon>Remove
        </button>
      </div>
    </div>`}renderList(){if(!this.items)return this.loadError?r`<hud-error variant="block" heading="Couldn't load your companies" message=${this.loadError} data-testid="companies-load-error" @hud-retry=${()=>{this.load()}}></hud-error>`:r`<hud-state kind="loading" heading="Loading your companies…"></hud-state>`;if(!this.items.length)return r`<div class="empty" data-testid="companies-empty">
        <p>No companies yet: add one or restore the starter list.</p>
        <button type="button" class="btn" data-testid="companies-restore-seed" @click=${()=>{this.restoreSeed()}}>Restore the starter list</button>
      </div>`;const t=this.items.filter(e=>Qi(e,this.needle,this.cat,this.show));return t.length?Zi(t,this.categories).map(([e,s])=>r`<section class="portal-group" data-testid="company-group" aria-labelledby="cg-${e}">
        <h3 id="cg-${e}">${se(e)} <span class="tag">${s.filter(i=>i.enabled).length} of ${s.length} on</span></h3>
        <div class="portal-grid">${s.map(i=>this.renderRow(i))}</div>
      </section>`):r`<div class="empty">
        <p>No company matches. Clear the search or pick another filter.</p>
        <button type="button" class="btn sm" @click=${()=>this.clearFilters()}>Clear filters</button>
      </div>`}renderAdd(){const t=this.candidate,e=this.addError?" company-add-error":"";return r`<form class="company-add" data-testid="company-add-form" novalidate @submit=${s=>{this.find(s)}}>
        <label class="field-label" for="company-add">Add a company</label>
        <div class="company-add-row">
          <input
            id="company-add"
            class="field-input"
            data-testid="company-add"
            type="text"
            maxlength="300"
            autocomplete="off"
            placeholder="Name, careers link or ats:slug"
            aria-invalid=${this.addError?"true":"false"}
            aria-describedby="company-add-hint${e}"
            @input=${s=>{this.addText=s.target.value,this.addError&&(this.addError="")}}
          />
          <button type="submit" class="btn primary" data-testid="company-find" aria-busy=${this.finding?"true":"false"} ?disabled=${this.finding||this.saving}>
            ${this.finding?r`<span class="spin" aria-hidden="true"></span>Looking…`:"Find"}
          </button>
        </div>
        <p class="hint" id="company-add-hint">
          Found boards are shown before anything is saved.<hud-info-tip
            label="About adding a company"
            text="Paste a careers or job link from Greenhouse, Lever, Ashby, Workable or SmartRecruiters, type greenhouse:acme, or just the name: the starter list is checked first, then a few likely board names on each site (at most 8 requests). LinkedIn, Naukri, Indeed, Glassdoor and Wellfound can't be added: their terms forbid automated access."
          ></hud-info-tip>
        </p>
        ${this.addError?r`<p class="field-error" id="company-add-error" data-testid="company-add-error" role="alert">${this.addError}</p>`:d}
      </form>
      ${t?r`<div class="company-confirm" data-testid="company-confirm" role="group" aria-labelledby="company-confirm-text" tabindex="-1">
            <p id="company-confirm-text">
              <b>${ia(t)}</b>
              ${t.board_url?r` <a href=${t.board_url} target="_blank" rel="noopener noreferrer" aria-label="Open the ${t.name} job board in a new tab">Board <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon></a>`:d}
            </p>
            ${this.already&&!this.already.removed?r`<p class="note">${this.already.name} is already in your list.</p>
                  <div class="actions"><button type="button" class="btn" data-testid="company-confirm-cancel" @click=${()=>this.cancelAdd()}>OK</button></div>`:r`<div class="actions">
                  ${this.already?.removed?r`<button type="button" class="btn primary" data-testid="company-confirm-restore" aria-busy=${this.restoring?"true":"false"} ?disabled=${this.restoring} @click=${()=>{this.restore({id:this.already.id,name:this.already.name}).then(()=>this.cancelAdd())}}>Restore</button>`:r`<button type="button" class="btn primary" data-testid="company-confirm-add" aria-busy=${this.saving?"true":"false"} ?disabled=${this.saving} @click=${()=>{this.confirmAdd()}}>
                        ${this.saving?r`<span class="spin" aria-hidden="true"></span>Adding…`:"Add"}
                      </button>`}
                  <button type="button" class="btn ghost" data-testid="company-confirm-cancel" @click=${()=>this.cancelAdd()}>Cancel</button>
                </div>`}
          </div>`:d}`}renderRefresh(){const t=this.progress;return r`<div class="companies-refresh">
      <button type="button" class="btn" data-testid="companies-refresh" ?disabled=${!!t} aria-describedby=${t?"companies-progress":"companies-last-run"} @click=${()=>{this.refresh()}}>
        <sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Refresh companies
      </button>
      ${t?r`<span class="note" id="companies-progress" data-testid="companies-progress" role="status"><span class="spin" aria-hidden="true"></span>${sa(t)}${t.new?` · ${t.new} new`:""}</span>
            <button type="button" class="btn sm ghost" data-testid="companies-cancel" ?disabled=${this.cancelling} @click=${()=>{this.cancel()}}>${this.cancelling?"Stopping…":"Cancel"}</button>`:r`<span class="note" id="companies-last-run" data-testid="companies-last-run">${xe(this.lastRun)}</span>`}
      <hud-info-tip label="About refreshing companies" text=${la}></hud-info-tip>
      ${this.interval===null?d:r`<span class="interval">
            <sl-select
              size="small"
              hoist
              label="Refresh every"
              data-testid="index-interval"
              .value=${String(this.interval)}
              ?disabled=${this.intervalBusy}
              aria-busy=${this.intervalBusy?"true":"false"}
              @sl-change=${e=>{this.saveInterval(Number(e.target.value))}}
            >
              ${Es.map(e=>r`<sl-option value=${String(e)}>${e} h</sl-option>`)}
            </sl-select>
            ${this.intervalBusy?r`<span class="spin" aria-hidden="true"></span>`:d}
            ${this.intervalError?r`<span class="field-error" data-testid="index-interval-error" role="alert"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>Not saved: ${this.intervalError}</span>`:d}
          </span>`}
    </div>`}render(){const t=this.items??[],e=t.filter(s=>s.enabled).length;return r`<section class="panel" data-testid="companies-panel" aria-labelledby="h-companies">
      <h2 id="h-companies">Companies <span class="tag" data-testid="companies-count">${this.items?`${e} of ${t.length} on`:""}</span></h2>
      <p class="hint" data-testid="companies-hint">Whole job boards from companies’ own career sites.<hud-info-tip label="About company boards" text=${na}></hud-info-tip></p>
      ${this.renderAdd()} ${this.renderRefresh()}
      <div class="portals-bar">
        <div class="field portals-find">
          <label class="field-label" for="companies-search">Find a company</label>
          <input id="companies-search" class="field-input" data-testid="companies-search" type="search" maxlength="60" placeholder="Name, site or region" aria-controls="companies-list" @input=${this.onSearch} />
        </div>
        <sl-select
          class="portals-cat"
          data-testid="companies-category"
          label="Category"
          hoist
          aria-controls="companies-list"
          .value=${this.cat||kt}
          @sl-change=${s=>{const i=Et(s);this.cat=i===kt?"":i}}
        >
          <sl-option value=${kt}>All categories</sl-option>
          ${this.categories.map(s=>r`<sl-option value=${s}>${se(s)}</sl-option>`)}
        </sl-select>
        <sl-radio-group
          class="portals-show"
          data-testid="companies-status"
          label="Show"
          name="companies-status"
          aria-controls="companies-list"
          .value=${this.show||kt}
          @sl-change=${s=>{const i=Et(s);this.show=i===kt?"":i}}
        >
          <sl-radio-button value=${kt}>All</sl-radio-button>
          <sl-radio-button value="on">On</sl-radio-button>
          <sl-radio-button value="paused">Paused</sl-radio-button>
          <sl-radio-button value="failing">Failing</sl-radio-button>
        </sl-radio-group>
      </div>
      <div class="sr-only" data-testid="companies-live" role="status" aria-live="polite">${this.live}</div>
      <div id="companies-list" data-testid="companies-list" aria-busy=${this.items?"false":"true"}>${this.renderList()}</div>
    </section>`}};b([R({type:Boolean})],v.prototype,"active",2);b([l()],v.prototype,"items",2);b([l()],v.prototype,"categories",2);b([l()],v.prototype,"loadError",2);b([l()],v.prototype,"needle",2);b([l()],v.prototype,"cat",2);b([l()],v.prototype,"show",2);b([l()],v.prototype,"busy",2);b([l()],v.prototype,"errors",2);b([l()],v.prototype,"restoring",2);b([l()],v.prototype,"addText",2);b([l()],v.prototype,"addError",2);b([l()],v.prototype,"finding",2);b([l()],v.prototype,"saving",2);b([l()],v.prototype,"candidate",2);b([l()],v.prototype,"already",2);b([l()],v.prototype,"progress",2);b([l()],v.prototype,"cancelling",2);b([l()],v.prototype,"lastRun",2);b([l()],v.prototype,"live",2);b([l()],v.prototype,"interval",2);b([l()],v.prototype,"intervalBusy",2);b([l()],v.prototype,"intervalError",2);v=b([$("hud-settings-companies")],v);var da=Object.defineProperty,ca=Object.getOwnPropertyDescriptor,j=(t,e,s,i)=>{for(var a=i>1?void 0:i?ca(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&da(e,s,a),a};const ha="Adzuna and Jooble are job search engines with official APIs. Each needs a free key you create on their site. Keys are kept only in your system keychain, never in a file or the database. A search sends them only your search words and the place below, at most a few times per refresh. Their listings join your job index and age out after 21 days; a company board’s copy of the same role always wins. Careerjet is not offered: its API needs your IP address on every call.";function ua(t){if(!t.configured)return{text:"Off: add a key to use it",tone:"none"};switch(t.status){case"ok":return{text:`On · ${N(t.listings,"open listing")} · ${t.used_today} of ${t.daily_budget} requests today`,tone:"ok"};case"key_rejected":return{text:t.message??`${t.label} rejected the key. Check it, or get a new one.`,tone:"fail"};case"rate_limited":return{text:t.message??`${t.label} asked to slow down; it tries again later.`,tone:"warn"};case"error":return{text:`Failing: ${t.message??"no answer"}`,tone:"fail"};default:return{text:"Key saved in your system keychain · used on the next refresh",tone:"ok"}}}const pa={in:"India",gb:"United Kingdom",us:"United States",au:"Australia",ca:"Canada",de:"Germany",fr:"France",nl:"Netherlands",sg:"Singapore"},Tt=t=>t instanceof Error?t.message:String(t);let D=class extends x{constructor(){super(...arguments),this.active=!1,this.items=null,this.absent=!1,this.loadError="",this.location="",this.country="in",this.countries=["in"],this.placeBusy=!1,this.placeError="",this.drafts=new Map,this.busy=new Map,this.errors=new Map,this.results=new Map,this.live="",this.confirming=null}createRenderRoot(){return this}willUpdate(t){t.has("active")&&this.active&&this.load()}async load(){try{const t=await p.aggregators.list();this.items=t.providers,this.location=t.config.location,this.country=t.config.country,this.countries=t.countries,this.loadError=""}catch(t){if(f(t))return;t instanceof ct&&t.status===404?this.absent=!0:this.loadError=Tt(t)}}set(t,e,s){const i=new Map(t);return s===void 0?i.delete(e):i.set(e,s),i}replace(t){this.items=(this.items??[]).map(e=>e.id===t.id?t:e)}draftOf(t){return this.drafts.get(t.id)??{}}filled(t){const e=this.draftOf(t);return t.fields.every(s=>(e[s.name]??"").trim().length>0)}async save(t){if(!(!this.filled(t)||this.busy.has(t.id))){this.busy=this.set(this.busy,t.id,"Saving…"),this.errors=this.set(this.errors,t.id,void 0);try{const e=Object.fromEntries(t.fields.map(i=>[i.name,(this.draftOf(t)[i.name]??"").trim()])),s=await p.aggregators.saveKey(t.id,e);this.drafts=this.set(this.drafts,t.id,void 0),this.replace(s.provider),this.say(`${t.label} key saved in your system keychain.`)}catch(e){const s=e instanceof ct&&e.field?e.field:t.fields[0]?.name??"key";this.errors=this.set(this.errors,t.id,{field:s,message:Tt(e)})}finally{this.busy=this.set(this.busy,t.id,void 0)}}}async test(t){if(!this.busy.has(t.id)){this.busy=this.set(this.busy,t.id,"Testing…"),this.results=this.set(this.results,t.id,void 0),this.errors=this.set(this.errors,t.id,void 0);try{const e=await p.aggregators.test(t.id);this.replace(e.provider);const s=`Works: found ${N(e.listings,"listing")} for “${e.query}”.`;this.results=this.set(this.results,t.id,s),this.say(s)}catch(e){this.errors=this.set(this.errors,t.id,{field:"",message:Tt(e)}),this.load()}finally{this.busy=this.set(this.busy,t.id,void 0)}}}async removeKey(t){if(!this.busy.has(t.id)){this.busy=this.set(this.busy,t.id,"Removing…");try{const e=await p.aggregators.removeKey(t.id);this.confirming=null,this.replace(e.provider),this.results=this.set(this.results,t.id,void 0),this.say(`${t.label} is off: its key is removed from your system keychain${e.closed?` and ${N(e.closed,"listing")} left your results`:""}.`)}catch(e){g.show({message:`Couldn't remove the ${t.label} key: ${Tt(e)}`,variant:"error",key:`agg-remove-${t.id}`,action:{label:"Retry",run:()=>{this.removeKey(t)}}})}finally{this.busy=this.set(this.busy,t.id,void 0)}}}async savePlace(t){t.preventDefault(),this.placeBusy=!0,this.placeError="";try{const e=await p.aggregators.setConfig({location:this.location.trim(),country:this.country});this.location=e.config.location,this.say(e.config.location?`Aggregator searches now name ${e.config.location}.`:"Aggregator searches name no place.")}catch(e){this.placeError=Tt(e)}finally{this.placeBusy=!1}}say(t){this.live=t}renderProvider(t){const e=ua(t),s=this.busy.get(t.id),i=this.errors.get(t.id),a=this.results.get(t.id),o=this.draftOf(t);return r`<div class="agg-card" data-testid="agg-${t.id}" role="group" aria-labelledby="agg-h-${t.id}">
      <div class="agg-head">
        <h3 id="agg-h-${t.id}">${t.label}</h3>
        <a class="agg-signup" data-testid="agg-signup" href=${t.signup_url} target="_blank" rel="noopener noreferrer">Get a key<sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon></a>
      </div>
      <p class="agg-status tone-${e.tone}" data-testid="agg-status">${e.text}</p>
      <form class="agg-fields" @submit=${n=>{n.preventDefault(),this.save(t)}}>
        ${t.fields.map(n=>{const c=`agg-${t.id}-${n.name}`,h=!!i&&i.field===n.name;return r`<div class="field">
            <label class="field-label" for=${c}>${n.label}</label>
            <input
              id=${c}
              class="field-input"
              type="password"
              autocomplete="off"
              spellcheck="false"
              maxlength="200"
              placeholder=${t.configured?"Saved · paste to replace":"Paste it here"}
              aria-invalid=${h?"true":"false"}
              aria-describedby=${h?`${c}-err`:t.fields.length>1?`agg-${t.id}-need`:d}
              .value=${o[n.name]??""}
              @input=${u=>this.drafts=this.set(this.drafts,t.id,{...this.draftOf(t),[n.name]:u.target.value})}
            />
          </div>`})}
        ${t.fields.length>1?r`<p class="hint" id="agg-${t.id}-need">Both fields are needed.</p>`:d}
        <div class="agg-actions">
          <button type="submit" class="btn success" data-testid="agg-save" ?disabled=${!this.filled(t)||!!s} aria-busy=${s==="Saving…"?"true":"false"}>
            ${s==="Saving…"?r`<span class="spin" aria-hidden="true"></span>Saving…`:r`<sl-icon name="key" aria-hidden="true"></sl-icon>Save`}
          </button>
          ${t.configured?r`<button type="button" class="btn info" data-testid="agg-test" ?disabled=${!!s} aria-busy=${s==="Testing…"?"true":"false"} @click=${()=>{this.test(t)}}>
                  ${s==="Testing…"?r`<span class="spin" aria-hidden="true"></span>Testing…`:r`<sl-icon name="plug" aria-hidden="true"></sl-icon>Test connection`}
                </button>
                ${this.confirming===t.id?r`<span class="agg-confirm" role="group" aria-label="Remove the ${t.label} key?">
                      <span>Remove the key and its listings?</span>
                      <button type="button" class="btn danger solid" data-testid="agg-remove-confirm" ?disabled=${!!s} aria-busy=${s==="Removing…"?"true":"false"} @click=${()=>{this.removeKey(t)}}>
                        ${s==="Removing…"?r`<span class="spin" aria-hidden="true"></span>Removing…`:"Remove"}
                      </button>
                      <button type="button" class="btn ghost" data-testid="agg-remove-cancel" @click=${()=>this.confirming=null}>Cancel</button>
                    </span>`:r`<button type="button" class="btn danger" data-testid="agg-remove" ?disabled=${!!s} @click=${()=>this.confirming=t.id}>
                      <sl-icon name="trash3" aria-hidden="true"></sl-icon>Remove
                    </button>`}`:d}
        </div>
      </form>
      ${i?r`<p class="field-error" data-testid="agg-error" id=${i.field?`agg-${t.id}-${i.field}-err`:d} role="alert"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>${i.message}</p>`:d}
      ${a?r`<p class="agg-result" data-testid="agg-result" role="status"><sl-icon name="check-circle" aria-hidden="true"></sl-icon>${a}</p>`:d}
      ${t.attribution?r`<p class="hint">Listings show “<a class="agg-attr" href=${t.attribution.url} target="_blank" rel="noopener noreferrer">${t.attribution.text}</a>”.</p>`:d}
    </div>`}render(){return this.absent?d:r`<section class="panel" data-testid="aggregators-panel" aria-labelledby="h-aggregators">
      <h2 id="h-aggregators">Aggregators</h2>
      <p class="hint">Optional job search engines, with your own free key.<hud-info-tip label="About aggregators" text=${ha}></hud-info-tip></p>
      ${this.loadError?r`<p class="field-error" data-testid="aggregators-load-error" role="alert">Couldn't load the aggregators: ${this.loadError} <button type="button" class="btn sm" @click=${()=>{this.load()}}>Retry</button></p>`:d}
      ${this.items===null&&!this.loadError?r`<p class="hint" aria-busy="true"><span class="spin" aria-hidden="true"></span>Loading…</p>`:d}
      ${this.items?r`<form class="agg-place" @submit=${t=>{this.savePlace(t)}}>
              <div class="field">
                <label class="field-label" for="agg-location">Place they search</label>
                <input id="agg-location" class="field-input" data-testid="agg-location" maxlength="80" placeholder="e.g. Bengaluru" .value=${this.location} @input=${t=>this.location=t.target.value} />
              </div>
              <div class="field">
                <label class="field-label" for="agg-country">Country</label>
                <select id="agg-country" class="field-input" data-testid="agg-country" .value=${this.country} @change=${t=>this.country=t.target.value}>
                  ${this.countries.map(t=>r`<option value=${t} ?selected=${t===this.country}>${pa[t]??t.toUpperCase()}</option>`)}
                </select>
              </div>
              <button type="submit" class="btn success sm" data-testid="agg-place-save" ?disabled=${this.placeBusy} aria-busy=${this.placeBusy?"true":"false"}>${this.placeBusy?"Saving…":"Save place"}</button>
              ${this.placeError?r`<span class="field-error" role="alert">${this.placeError}</span>`:d}
            </form>
            <div class="agg-list">${this.items.map(t=>this.renderProvider(t))}</div>`:d}
      <div class="sr-only" role="status" aria-live="polite">${this.live}</div>
    </section>`}};j([R({type:Boolean})],D.prototype,"active",2);j([l()],D.prototype,"items",2);j([l()],D.prototype,"absent",2);j([l()],D.prototype,"loadError",2);j([l()],D.prototype,"location",2);j([l()],D.prototype,"country",2);j([l()],D.prototype,"countries",2);j([l()],D.prototype,"placeBusy",2);j([l()],D.prototype,"placeError",2);j([l()],D.prototype,"drafts",2);j([l()],D.prototype,"busy",2);j([l()],D.prototype,"errors",2);j([l()],D.prototype,"results",2);j([l()],D.prototype,"live",2);j([l()],D.prototype,"confirming",2);D=j([$("hud-settings-aggregators")],D);var ma=Object.defineProperty,fa=Object.getOwnPropertyDescriptor,bt=(t,e,s,i)=>{for(var a=i>1?void 0:i?fa(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&ma(e,s,a),a};const ga="Some job pages only show their text after scripts run. When a link can't be read any other way, open it in the separate auto-apply browser to read it. Never your everyday browser or its sign-ins. Off: paste the job description instead.";let pt=class extends x{constructor(){super(...arguments),this.active=!1,this.on=null,this.loadError="",this.saving=!1,this.saveError=null,this.liveText=""}createRenderRoot(){return this}willUpdate(t){t.has("active")&&this.active&&this.load()}async load(){this.loadError="";try{this.on=(await p.fetchFallback.get()).on}catch(t){if(f(t))return;this.loadError=t instanceof Error?t.message:String(t)}}async save(t,e=!1){if(!this.saving){this.saving=!0,this.saveError=null;try{this.on=(await p.fetchFallback.set({on:t})).on,this.say(`Read hard pages is ${this.on?"on":"off"}.`)}catch(s){const i=s instanceof Error?s.message:String(s);this.saveError={message:i,want:t},this.say(`Read hard pages was not saved: ${i}`)}finally{this.saving=!1}await this.updateComplete,this.saveError?this.querySelector('[data-testid="hard-pages-error"]')?.focusRetry?.():e&&this.querySelector('[data-testid="hard-pages-switch"]')?.focus()}}say(t){this.liveText="",setTimeout(()=>this.liveText=t,30)}renderBody(){return this.on===null?this.loadError?r`<hud-error variant="block" data-testid="hard-pages-load-error" heading="Couldn't load this setting" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`:r`<hud-state kind="loading" data-testid="hard-pages-loading" heading="Loading…"></hud-state>`:r`<div class="actions hard-pages-row" data-testid="hard-pages-row" aria-busy=${this.saving?"true":"false"}>
        <sl-switch
          data-testid="hard-pages-switch"
          aria-describedby="hard-pages-hint"
          .checked=${L(this.on)}
          ?disabled=${this.saving}
          @sl-change=${t=>{this.save(t.target.checked)}}
          >Read hard pages</sl-switch
        >
        <hud-info-tip label="About Read hard pages" text=${ga}></hud-info-tip>
        ${this.saving?r`<span class="note" role="status"><span class="spin" aria-hidden="true"></span> Saving…</span>`:d}
      </div>
      <p class="hint" id="hard-pages-hint">Uses the separate auto-apply browser.</p>
      ${this.saveError?r`<hud-error
            variant="banner"
            no-dismiss
            data-testid="hard-pages-error"
            retry-testid="hard-pages-retry"
            heading="Not saved"
            message=${this.saveError.message}
            @hud-retry=${()=>{this.save(this.saveError?.want??!this.on,!0)}}
          ></hud-error>`:d}`}render(){return r`<section class="panel" data-testid="hard-pages-panel" aria-labelledby="h-hard-pages">
      <h2 id="h-hard-pages">Job links</h2>
      ${this.renderBody()}
      <div class="sr-only" data-testid="hard-pages-live" role="status" aria-live="polite">${this.liveText}</div>
    </section>`}};bt([R({type:Boolean})],pt.prototype,"active",2);bt([l()],pt.prototype,"on",2);bt([l()],pt.prototype,"loadError",2);bt([l()],pt.prototype,"saving",2);bt([l()],pt.prototype,"saveError",2);bt([l()],pt.prototype,"liveText",2);pt=bt([$("hud-settings-hard-pages")],pt);var ya=Object.defineProperty,va=Object.getOwnPropertyDescriptor,q=(t,e,s,i)=>{for(var a=i>1?void 0:i?va(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&ya(e,s,a),a};const ba=120,xt="all";let O=class extends x{constructor(){super(...arguments),this.active=!1,this.items=null,this.categories=[],this.enabledCount=0,this.loadError="",this.needle="",this.cat="",this.show="",this.busy=new Set,this.errors=new Map,this.live="",this.watchNote="",this.watchBad=[],this.watchSaving=!1,this.watchError="",this.searchTimer=null,this.watchDirty=!1,this.offSandbox=null,this.keptWatch=null,this.offGoto=null,this.watchLoaded=!1}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),this.offGoto=Pe(this,["watchlist"],()=>this.watchLoaded,async t=>{await this.updateComplete;const e=this.querySelector("#jobs-watchlist");if(!e)return!1;e.scrollIntoView?.({block:"center"}),e.focus({preventScroll:!0});const s=(t.id??"").trim().toLowerCase();if(!s||s==="watchlist")return!0;let i=0;for(const a of e.value.split(`
`)){if(a.trim().toLowerCase()===s){const o=i+(a.length-a.trimStart().length);return e.setSelectionRange(o,o+a.trim().length),!0}i+=a.length+1}return!1}),this.offSandbox=X(t=>{const e=this.querySelector("#jobs-watchlist");t&&this.watchDirty&&e&&this.keptWatch===null&&(this.keptWatch=e.value);const s=t?null:this.keptWatch;t||(this.keptWatch=null),this.errors=new Map,this.watchError="",this.watchDirty=!1,this.needle="",this.cat="";const i=this.querySelector("#portals-search");i&&(i.value="");const a=this.querySelector("#jobs-watchlist");a&&(a.value=s??"",this.watchDirty=s!==null,a.blur()),this.active&&(this.load(),this.loadWatch())})}disconnectedCallback(){super.disconnectedCallback(),this.offSandbox?.(),this.offGoto?.()}willUpdate(t){t.has("active")&&this.active&&(this.load(),this.loadWatch())}async load(){try{const t=await p.portals.list();this.items=t.portals,this.categories=t.categories??[],this.enabledCount=t.enabled_count,this.loadError=""}catch(t){if(f(t))return;this.loadError=t instanceof Error?t.message:String(t)}}async loadWatch(){try{const t=await p.jobs.watchlist(),e=this.querySelector("#jobs-watchlist");e&&!this.watchDirty&&!e.matches(":focus")&&(e.value=t.text??""),this.watchNote=this.noteOf(t),this.watchBad=t.invalid??[]}catch{}finally{this.watchLoaded=!0}}noteOf(t){return`${N((t.boards??[]).length,"company","companies")} watched`}async saveWatch(){if(!this.watchSaving){this.watchSaving=!0,this.watchError="";try{const t=this.querySelector("#jobs-watchlist")?.value??"",e=await p.jobs.saveWatchlist({text:t});this.watchNote=this.noteOf(e),this.watchBad=e.invalid??[],(this.querySelector("#jobs-watchlist")?.value??"")===t&&(this.watchDirty=!1),g.show({message:"Watchlist saved",variant:"ok",key:"watchlist"}),await this.updateComplete,A("settings:watchlist-saved")}catch(t){this.watchError=t instanceof Error?t.message:String(t)}finally{this.watchSaving=!1}}}async setPortal(t,e,s="switch"){const i=this.items?.find(h=>h.id===t);if(!i||this.busy.has(t))return;this.busy=new Set([...this.busy,t]);const a=new Map(this.errors);a.delete(t),this.errors=a;let o=!1;try{const h=await p.portals.setEnabled(t,{enabled:e}),u=h.portal;this.items=(this.items??[]).map(m=>m.id===t?{...m,...u}:m),this.enabledCount=typeof h.enabled_count=="number"?h.enabled_count:this.items.filter(m=>m.enabled).length,this.say(`${i.name} is ${e?"on":"off"}${i.access==="feed"?e?": searched from now on":": no longer searched":""}.`)}catch(h){o=!0;const u=h instanceof Error?h.message:String(h);this.errors=new Map(this.errors).set(t,{message:u,want:e}),this.say(`${i.name} was not saved: ${u}`)}finally{const h=new Set(this.busy);h.delete(t),this.busy=h}await this.updateComplete;const n=this.querySelector(`[data-testid="portal-row"][data-portal-id="${CSS.escape(t)}"]`);if(o){n?.querySelector('[data-testid="portal-error"]')?.focusRetry();return}const c=n?.querySelector('sl-switch[data-testid="portal-switch"]');(s==="retry"||this.matches(":focus-within"))&&c?.focus(),A("settings:portal-switched")}say(t){this.live="",setTimeout(()=>this.live=t,30)}onSearch(t){const e=t.target.value;this.searchTimer&&clearTimeout(this.searchTimer),this.searchTimer=setTimeout(()=>this.needle=e,ba)}row(t,e){const s=`portal-meta-${t.id}`,[i,a]=Fi(t),o=Ui(t.url),n=this.busy.has(t.id),c=this.errors.get(t.id),h=Gi(t),u=t.categories.filter(m=>m!==e).map(Jt).filter(m=>m!==t.region);return r`<div class="portal-row ${t.enabled?"on":""}" data-testid="portal-row" data-portal-id=${t.id} aria-busy=${n?"true":"false"}>
      <sl-switch
        class="portal-switch"
        data-testid="portal-switch"
        data-tutorial="sources-switch"
        .checked=${L(!!t.enabled)}
        ?disabled=${n}
        @sl-change=${m=>{this.setPortal(t.id,m.target.checked)}}
        ><span class="portal-name">${t.name}</span><span class="sr-only">, ${i}: ${a}</span></sl-switch
      >
      <div class="portal-access" data-testid="portal-access" data-tutorial="sources-access" id=${s}>
        <hud-chip tone=${t.access==="feed"?"ok":"neutral"}>${i}</hud-chip><span>${a}</span>
        ${t.no_automation?r`<sl-tooltip content="Its terms forbid scraping or automated access, so it is never fetched"
              ><hud-chip tone="warn" tabindex="0" aria-label="Never fetched: its terms forbid scraping or automated access">never fetched (its terms)</hud-chip></sl-tooltip
            >`:d}
      </div>
      <div class="portal-meta">
        <span>${t.region}</span>
        <a href=${t.url} target="_blank" rel="noopener noreferrer" aria-label="Open ${t.name} (${o}) in a new tab"
          ><span>${o}</span> <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon
        ></a>
      </div>
      ${u.length?r`<div class="portal-note">also ${u.join(", ")}</div>`:d}
      ${h?h.full?r`<sl-tooltip content=${h.full}><div class="portal-status ${h.tone}" data-testid="portal-status" tabindex="0">${h.text}</div></sl-tooltip>`:r`<div class="portal-status ${h.tone}" data-testid="portal-status">${h.text}</div>`:d}
      ${t.note?r`<div class="portal-note">${t.note}</div>`:d} ${t.access==="feed"&&t.terms?r`<div class="portal-note">${t.terms}</div>`:d}
      ${n?r`<div class="portal-note" role="status"><span class="spin" aria-hidden="true"></span> Saving…</div>`:d}
      ${c?r`<hud-error variant="banner" no-dismiss data-testid="portal-error" retry-testid="portal-retry" heading="Not saved" message=${c.message} @hud-retry=${()=>{this.setPortal(t.id,c.want,"retry")}}></hud-error>`:d}
    </div>`}renderList(){if(!this.items)return this.loadError?r`<hud-error variant="block" heading="Couldn't load the job portals" message=${this.loadError} data-testid="portals-load-error" @hud-retry=${()=>{this.load()}}></hud-error>`:r`<hud-state kind="loading" heading="Loading the job portals…"></hud-state>`;const t=this.items.filter(e=>Ni(e,this.needle,this.cat,this.show));return t.length?Mi(t,this.categories,this.cat).map(([e,s],i)=>r`<section class="portal-group" aria-labelledby="pg-${e}" ?data-tutorial-result=${i===0}>
        <h3 id="pg-${e}">${Jt(e)} <span class="tag">${s.filter(a=>a.enabled).length} of ${s.length} on</span></h3>
        <div class="portal-grid">${s.map(a=>this.row(a,e))}</div>
      </section>`):r`<div class="empty">
        <p>No portal matches. Clear the search or pick another category.</p>
        <button
          type="button"
          class="btn sm"
          @click=${()=>{this.needle="",this.cat="",this.show="";const e=this.querySelector("#portals-search");e&&(e.value="")}}
        >
          Clear filters
        </button>
      </div>`}render(){return r`<section class="panel" data-testid="portals-panel" aria-labelledby="h-portals">
        <h2 id="h-portals">Job portals <span class="tag" data-testid="portals-count">${this.items?`${this.enabledCount} of ${this.items.length} on`:""}</span></h2>
        <p class="hint">
          <b>Feeds</b> get your search words only; nothing else leaves this computer.<hud-info-tip
            label="About feeds and search links"
            text="Switched-on feeds are searched with your search words only (nothing else leaves this computer), politely: cached for 10 minutes and rate-limited. Search links appear under Jobs → “Also search on…” and open the portal in a new tab with your query filled in. Sites whose terms forbid automated access are only ever links."
          ></hud-info-tip>
        </p>
        <div class="portals-bar">
          <div class="field portals-find">
            <label class="field-label" for="portals-search">Find a portal</label>
            <input id="portals-search" class="field-input" data-testid="portals-search" data-tutorial="sources-search" type="search" maxlength="60" placeholder="Name, region or category" aria-controls="portals-list" @input=${this.onSearch} />
          </div>
          <sl-select
            class="portals-cat"
            id="portals-category"
            data-testid="portals-category"
            label="Category"
            hoist
            aria-controls="portals-list"
            .value=${this.cat||xt}
            @sl-change=${t=>{const e=Et(t);this.cat=e===xt?"":e}}
          >
            <sl-option value=${xt}>All categories</sl-option>
            ${this.categories.map(t=>r`<sl-option value=${t}>${Jt(t)}</sl-option>`)}
          </sl-select>
          <sl-radio-group
            class="portals-show"
            id="portals-show"
            data-testid="portals-show"
            label="Show"
            name="portals-show"
            aria-controls="portals-list"
            .value=${this.show||xt}
            @sl-change=${t=>{const e=Et(t);this.show=e===xt?"":e}}
          >
            <sl-radio-button value=${xt} data-testid="portals-show-all">All</sl-radio-button>
            <sl-radio-button value="on" data-testid="portals-show-on">On</sl-radio-button>
            <sl-radio-button value="off" data-testid="portals-show-off">Off</sl-radio-button>
          </sl-radio-group>
        </div>
        <div class="sr-only" data-testid="portals-live" role="status" aria-live="polite">${this.live}</div>
        <div id="portals-list" data-testid="portals-list" aria-busy=${this.items?"false":"true"}>${this.renderList()}</div>
      </section>
      <hud-settings-companies .active=${this.active}></hud-settings-companies>
      <hud-settings-aggregators .active=${this.active}></hud-settings-aggregators>
      <hud-settings-hard-pages .active=${this.active}></hud-settings-hard-pages>
      <section class="panel" aria-labelledby="h-watch">
        <h2 id="h-watch">Company watchlist</h2>
        <p class="hint" id="jobs-watchlist-hint">
          One per line: <code>greenhouse:company</code>, <code>lever:company</code>, <code>ashby:company</code> or a board link.<hud-info-tip
            label="About watchlist lines"
            text="One per line: greenhouse:company, lever:company, ashby:company, or a board link (boards.greenhouse.io/…, jobs.lever.co/…, jobs.ashbyhq.com/…, EU boards too)."
          ></hud-info-tip>
        </p>
        <div class="field">
          <label class="field-label" for="jobs-watchlist">Companies to watch</label>
          <textarea id="jobs-watchlist" class="field-input" data-size="md" data-testid="jobs-watchlist" data-tutorial="sources-watchlist" @input=${()=>this.watchDirty=!0} aria-describedby="jobs-watchlist-hint jobs-watchlist-note${this.watchBad.length?" jobs-watchlist-bad":""}" placeholder=${`greenhouse:stripe
lever:netflix
ashby:ramp`}></textarea>
        </div>
        ${this.watchBad.length?r`<p class="tone-warn" id="jobs-watchlist-bad" data-testid="jobs-watchlist-bad" role="status">
              <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${N(this.watchBad.length,"line")} not understood: ${this.watchBad.slice(0,3).join("; ")}${this.watchBad.length>3?"…":""}. Each line needs a board and a company, or a board link.</span>
            </p>`:d}
        ${this.watchError?r`<hud-error variant="banner" heading="Watchlist not saved" message=${this.watchError} @hud-retry=${()=>{this.saveWatch()}} @hud-dismiss=${()=>this.watchError=""}></hud-error>`:d}
        <div class="actions">
          <button type="button" class="btn primary" data-testid="jobs-watchlist-save" data-tutorial="sources-watchlist-save" aria-busy=${this.watchSaving?"true":"false"} ?disabled=${this.watchSaving} @click=${()=>{this.saveWatch()}}>
            ${this.watchSaving?r`<span class="spin" aria-hidden="true"></span>Saving…`:"Save watchlist"}
          </button>
          <span class="note" id="jobs-watchlist-note" role="status">${this.watchNote}</span>
        </div>
      </section>`}};q([R({type:Boolean})],O.prototype,"active",2);q([l()],O.prototype,"items",2);q([l()],O.prototype,"categories",2);q([l()],O.prototype,"enabledCount",2);q([l()],O.prototype,"loadError",2);q([l()],O.prototype,"needle",2);q([l()],O.prototype,"cat",2);q([l()],O.prototype,"show",2);q([l()],O.prototype,"busy",2);q([l()],O.prototype,"errors",2);q([l()],O.prototype,"live",2);q([l()],O.prototype,"watchNote",2);q([l()],O.prototype,"watchBad",2);q([l()],O.prototype,"watchSaving",2);q([l()],O.prototype,"watchError",2);O=q([$("hud-settings-sources")],O);function $a(t,e=Date.now()){if(!t)return{text:"Not run yet.",fail:!1};const s=Bt(t.finished_ms||t.started_ms,e);if(t.status==="running")return{text:"Running now…",fail:!1};if(t.status==="cancelled")return{text:`Last run ${s}: cancelled, nothing from it was stored.`,fail:!1};if(t.status==="failed")return{text:`Last run ${s} failed: ${t.note||"unknown error"}.`,fail:!0};const i=(t.errors??[]).length,a=i?` · ${N(i,"source")} failed`:"";return{text:`Last run ${s}: ${t.new_count?De(t.new_count):"no new matches"} · ${N(t.result_count,"listing")}${a}.`,fail:!1}}function wa(t){return`Every ${Zt(t.interval_hours)} · notify me about new matches scoring ${t.min_score}+`}function ka(t,e,s=Date.now()){return t.enabled?e?`Next run ${Oe(t.next_run_ms,s)}.`:"Runs only with Run now.":"Paused: it does not run on its own (Run now still works)."}function xa(t,e=Date.now()){return t?.length?`${t.map(i=>`${i.source} failed ${N(i.failures,"time")} (${i.error}); tried again ${i.retry_at_ms<=e?"on the next run":Oe(i.retry_at_ms,e)}`).join(". ")}. The other sources still run.`:""}function Ea(t,e){const s=e?.status??"ok";return s==="ok"?{text:`“${t}”: ${e?.new_count?De(e.new_count):"no new matches"} in ${N(e?.result_count??0,"listing")}.`,ok:!0}:s==="cancelled"?{text:"Run cancelled. Nothing from it was stored.",ok:!1}:{text:`Run failed: ${e?.note||"unknown error"}.`,ok:!1}}const Xt=[[1,"1 hour"],[6,"6 hours"],[12,"12 hours"],[24,"24 hours"],[72,"3 days"],[168,"7 days"]];var Sa=Object.defineProperty,Ca=Object.getOwnPropertyDescriptor,_=(t,e,s,i)=>{for(var a=i>1?void 0:i?Ca(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Sa(e,s,a),a};let z=class extends x{constructor(){super(...arguments),this.background=!1,this.editing=!1,this.confirming=!1,this.note="",this.error=null,this.editError="",this.minError="",this.editSaving=!1,this.switching=!1,this.deleting=!1,this.run=new qe(this)}createRenderRoot(){return this}send(t){this.dispatchEvent(new CustomEvent("hud-saved",{detail:t,bubbles:!0}))}async focusOn(t){await this.updateComplete;const e=this.querySelector(`[data-testid="${t}"]`);e?.updateComplete&&await e.updateComplete,e?e.focus():this.querySelector(`hud-error[retry-testid="${t}"]`)?.focusRetry()}async runNow(){if(this.run.busy)return;const t=this.item;this.note="",this.error=null,this.confirming=!1,this.send({kind:"live",text:`Running “${t.query.q}”…`});const e=this.matches(":focus-within"),s=await this.run.attempt(o=>p.savedSearches.run(String(t.id),{signal:o}));if(!s)return;let i;if(s.ok){const o=s.value;o.item&&this.send({kind:"replace",item:o.item});const n=Ea(t.query.q,o.run);i=n.text,n.ok||(this.note=i),at(rt.notificationsRefresh)}else s.aborted?(i="Run cancelled. Nothing from it was stored.",this.note=i,this.updateComplete.then(()=>A("settings:saved-run-cancelled"))):(i=`Run failed: ${s.error.message}`,this.error={message:i,retry:()=>{this.runNow()}});this.send({kind:"live",text:i});const a=document.activeElement;(e||this.matches(":focus-within")||!a||a===document.body)&&await this.focusOn(this.error?"saved-row-retry":"saved-run")}cancel(){p.savedSearches.cancel(String(this.item.id)).catch(()=>{}),this.run.cancel()}async setEnabled(t){if(this.switching)return;this.switching=!0,this.error=null;let e=!1;try{const s=await p.savedSearches.update(String(this.item.id),{enabled:t});this.send({kind:"replace",item:s}),this.send({kind:"live",text:t?`“${s.query.q}” runs on its own again.`:`Paused “${s.query.q}”: it does not run on its own.`}),e=!0}catch(s){this.error={message:`Couldn't ${t?"resume":"pause"} it: ${s instanceof Error?s.message:String(s)}`,retry:()=>{this.setEnabled(t)}}}finally{this.switching=!1}await this.focusOn(this.error?"saved-row-retry":"saved-enabled"),e&&A("settings:saved-paused")}async saveEdit(t){if(t.preventDefault(),this.editSaving)return;const e=this.querySelector('[data-testid="saved-edit-interval"]'),s=this.querySelector('[data-testid="saved-edit-min"]');if(this.editError="",this.minError=zi(s?.value??""),this.minError){await this.updateComplete,s?.focus();return}this.editSaving=!0;try{const i=await p.savedSearches.update(String(this.item.id),{interval_hours:Number(e?.value),min_score:Number(s?.value)});this.send({kind:"replace",item:i}),this.editing=!1,this.send({kind:"live",text:`Saved: “${i.query.q}” runs every ${Zt(i.interval_hours)} and notifies at ${i.min_score}+.`}),await this.focusOn("saved-edit"),A("settings:saved-edited")}catch(i){this.editError=`Not saved: ${i instanceof Error?i.message:String(i)}`;const a=i?.field;await this.updateComplete,(a==="interval_hours"?e:s)?.focus()}finally{this.editSaving=!1}}onArmed(t){this.confirming=t.detail.armed,this.confirming&&(this.editing=!1)}async deleteSearch(){if(!this.deleting){this.deleting=!0,this.confirming=!1,this.error=null;try{await p.savedSearches.remove(String(this.item.id)),this.send({kind:"deleted",id:this.item.id,q:this.item.query.q})}catch(t){this.confirming=!1,this.error={message:`Not deleted: ${t instanceof Error?t.message:String(t)}`,retry:()=>{this.deleteSearch()}},await this.focusOn("saved-row-retry")}finally{this.deleting=!1}}}editForm(t){const e=Xt.some(([a])=>a===t.interval_hours)?Xt:[...Xt,[t.interval_hours,Zt(t.interval_hours)]],s=String(t.id),i=[`saved-min-help-${s}`,this.minError?`saved-min-err-${s}`:"",this.editError?`saved-edit-err-${s}`:""].filter(Boolean).join(" ");return r`<form class="saved-edit" novalidate @submit=${a=>{this.saveEdit(a)}}>
      <div class="saved-edit-fields">
        <sl-select id="saved-int-${s}" class="saved-int" label="Check every" hoist data-testid="saved-edit-interval" data-tutorial="saved-interval" .value=${String(t.interval_hours)} @sl-change=${a=>Et(a)}>
          ${e.map(([a,o])=>r`<sl-option value=${String(a)}>${o}</sl-option>`)}
        </sl-select>
        <div class="field saved-min">
          <label class="field-label" for="saved-min-${s}">Notify at score</label>
          <input
            type="number"
            class="field-input"
            min="0"
            max="100"
            step="1"
            inputmode="numeric"
            id="saved-min-${s}"
            data-testid="saved-edit-min"
            .value=${String(t.min_score)}
            aria-invalid=${this.minError||this.editError?"true":"false"}
            aria-describedby=${i}
            @input=${()=>this.minError=""}
          />
          <p class="field-help" id="saved-min-help-${s}">A whole number from 0 to 100.</p>
        </div>
      </div>
      ${this.minError?r`<p class="field-error" id="saved-min-err-${s}" data-testid="saved-edit-min-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.minError}</p>`:d}
      <div class="saved-edit-actions">
        <button
          type="button"
          class="btn ghost"
          data-testid="saved-edit-cancel"
          @click=${()=>{this.editing=!1,this.editError="",this.minError="",this.focusOn("saved-edit")}}
        >
          Cancel
        </button>
        <button type="submit" class="btn primary" data-testid="saved-edit-save" data-tutorial="saved-edit-save" aria-busy=${this.editSaving?"true":"false"} ?disabled=${this.editSaving}>
          ${this.editSaving?r`<span class="spin" aria-hidden="true"></span>Saving…`:"Save changes"}
        </button>
      </div>
      ${this.editError?r`<p class="field-error saved-edit-error" role="alert" data-testid="saved-edit-error" id="saved-edit-err-${s}"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${this.editError}</span></p>`:d}
    </form>`}render(){const t=this.item,e=t.query,s=this.run.busy,i=$a(t.last_run),a=xa(t.backoff),o=[e.location,e.remote_only?"remote only":""].filter(Boolean).join(" · ");return r`<div class="saved-row" data-testid="saved-row" data-id=${String(t.id)} role="group" aria-label="Saved search ${e.q}">
      <div class="saved-head">
        <div class="saved-title"><span class="saved-q">${e.q}</span> ${Ie(t,"saved search")}${o?r`<span class="note"> · ${o}</span>`:d}</div>
        <sl-switch
          class="saved-switch"
          data-testid="saved-enabled"
          data-tutorial="saved-switch"
          .checked=${L(!!t.enabled)}
          aria-busy=${this.switching?"true":"false"}
          @sl-change=${n=>{this.setEnabled(n.target.checked)}}
          >Runs on its own</sl-switch
        >
      </div>
      <div class="saved-meta" data-testid="saved-meta">${wa(t)}</div>
      <div class="saved-next" data-testid="saved-next">${ka(t,this.background)}</div>
      <div class="saved-last ${i.fail?"fail":""}" data-testid="saved-last">${i.text}</div>
      ${a?r`<div class="saved-backoff" data-testid="saved-backoff"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${a}</span></div>`:d}
      ${this.editing?this.editForm(t):d}
      <div class="actions saved-actions">
        <button type="button" class="btn sm saved-run" data-testid="saved-run" data-tutorial="saved-run" aria-busy=${s?"true":"false"} aria-disabled=${s?"true":"false"} @click=${()=>{this.runNow()}}>
          ${s?r`<span class="spin" aria-hidden="true"></span>Running… ${Re(this.run.elapsedMs)}`:r`<sl-icon name="play-fill" aria-hidden="true"></sl-icon>Run now`}
        </button>
        ${s?r`<button type="button" class="btn sm ghost" data-testid="saved-run-cancel" data-tutorial="saved-run-cancel" aria-label="Cancel the run of ${e.q}" @click=${()=>this.cancel()}>Cancel</button>`:d}
        <button
          type="button"
          class="btn sm"
          data-testid="saved-edit"
          data-tutorial="saved-edit"
          aria-expanded=${this.editing?"true":"false"}
          ?disabled=${s}
          @click=${()=>{this.editing=!this.editing,this.editError="",this.minError="",this.focusOn(this.editing?"saved-edit-interval":"saved-edit")}}
        >
          <sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit
        </button>
        ${this.confirming?r`<span class="saved-confirm-note" id="saved-del-note-${String(t.id)}">Its past notifications stay.</span>`:d}
        <hud-confirm-delete
          class="saved-delete push"
          size="sm"
          item=${`“${e.q}”`}
          data-testid=${this.confirming?"saved-delete-confirm":"saved-delete"}
          data-tutorial="saved-delete"
          aria-busy=${this.deleting?"true":"false"}
          ?disabled=${this.deleting}
          @armed-change=${n=>this.onArmed(n)}
          @hud-confirm=${()=>{this.deleteSearch()}}
        ></hud-confirm-delete>
      </div>
      ${this.error?r`<hud-error
            variant="banner"
            no-dismiss
            data-testid="saved-error-row"
            retry-testid="saved-row-retry"
            heading=${this.error.message}
            ?no-retry=${!this.error.retry}
            @hud-retry=${()=>{const n=this.error?.retry;this.error=null,n?.()}}
          ></hud-error>`:d}
      <div class="note" data-testid="saved-note" role="status">${this.note}</div>
    </div>`}};_([R({attribute:!1})],z.prototype,"item",2);_([R({type:Boolean})],z.prototype,"background",2);_([l()],z.prototype,"editing",2);_([l()],z.prototype,"confirming",2);_([l()],z.prototype,"note",2);_([l()],z.prototype,"error",2);_([l()],z.prototype,"editError",2);_([l()],z.prototype,"minError",2);_([l()],z.prototype,"editSaving",2);_([l()],z.prototype,"switching",2);_([l()],z.prototype,"deleting",2);z=_([$("hud-saved-row")],z);let mt=class extends x{constructor(){super(...arguments),this.active=!1,this.items=null,this.background=!1,this.limit=20,this.loadError="",this.live="",this.offSandbox=null,this.offGoto=null,this.gen=0}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),this.offGoto=Pe(this,["saved_search"],()=>this.items!==null,async t=>{await this.updateComplete;const e=t.id?this.querySelector(`[data-testid="saved-row"][data-id="${CSS.escape(t.id)}"]`):null;return e?(e.scrollIntoView?.({block:"center"}),e.querySelector('[data-testid="saved-run"], button')?.focus({preventScroll:!0}),!0):t.id&&t.id!=="saved"?!1:(this.querySelector("#h-saved")?.focus(),!0)}),this.offSandbox=X(()=>{this.gen++,this.items=null,this.loadError="",this.active&&this.load()})}disconnectedCallback(){super.disconnectedCallback(),this.offSandbox?.(),this.offGoto?.()}willUpdate(t){t.has("active")&&this.active&&this.load()}async load(){const t=this.gen;try{const e=await p.savedSearches.list();if(t!==this.gen)return;this.items=e.items,this.background=!!e.scheduler?.background,this.limit=e.limit||20,this.loadError=""}catch(e){if(t!==this.gen)return;this.loadError=e instanceof Error?e.message:String(e)}}say(t){this.live="",setTimeout(()=>this.live=t,30)}async onRow(t){const e=t.detail;if(e.kind==="live")this.say(e.text);else if(e.kind==="replace")this.items=(this.items??[]).map(s=>s.id===e.item.id?e.item:s);else{const s=(this.items??[]).findIndex(a=>a.id===e.id);this.items=(this.items??[]).filter(a=>a.id!==e.id),this.say(`Deleted “${e.q}”.`),this.updateComplete.then(()=>A("settings:saved-deleted")),await this.updateComplete;const i=this.querySelectorAll('[data-testid="saved-row"] [data-testid="saved-run"]');(i[Math.min(s,i.length-1)]??this.querySelector('[data-testid="saved-list"] a')??this.querySelector("#h-saved"))?.focus()}}render(){const t=this.items;return r`<section class="panel" aria-labelledby="h-saved" data-testid="saved-panel">
      <h2 id="h-saved" tabindex="-1">Saved searches <span class="tag">${t?.length?`${t.length} of ${this.limit}`:""}</span></h2>
      <p class="hint" data-testid="saved-sched">
        ${this.background?"Each search runs on its own; new matches appear under the bell.":"Automatic runs are off: a search runs when you press Run now."}<hud-info-tip
          label="About saved search runs"
          text=${this.background?"Each search runs on its own while the app is running, through the same job sources as a manual search. Only the search words are sent; new matches appear under the bell, and nothing is emailed.":"Automatic runs are turned off for this app, so searches run only when you press Run now. Only the search words are sent to the job sources."}
        ></hud-info-tip>
      </p>
      <div class="saved-list" data-testid="saved-list" @hud-saved=${e=>{this.onRow(e)}}>
        ${t===null?this.loadError?r`<hud-error variant="block" data-testid="saved-error" heading="Couldn't load your saved searches" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`:r`<hud-state kind="loading" heading="Loading your saved searches…"></hud-state>`:t.length?Ls(t,e=>String(e.id),e=>r`<hud-saved-row .item=${e} ?background=${this.background}></hud-saved-row>`):r`<div class="empty">
                <p>No saved searches yet. In Jobs, type what you are looking for and press <b>Save this search</b>: it runs on its own, and the bell tells you about new matches.</p>
                <a class="btn sm primary" href="#jobs"><sl-icon name="briefcase" aria-hidden="true"></sl-icon>Go to Jobs</a>
              </div>`}
      </div>
      <div class="sr-only" data-testid="saved-live" role="status" aria-live="polite">${this.live}</div>
    </section>`}};_([R({type:Boolean})],mt.prototype,"active",2);_([l()],mt.prototype,"items",2);_([l()],mt.prototype,"background",2);_([l()],mt.prototype,"limit",2);_([l()],mt.prototype,"loadError",2);_([l()],mt.prototype,"live",2);mt=_([$("hud-settings-saved")],mt);const ie="delete everything";function Se(t){return t.trim()===ie}const Me=[{id:"send",label:"Send"},{id:"approval",label:"Approval"},{id:"profile_edit",label:"Profile edit"},{id:"import",label:"Import"},{id:"export",label:"Export"},{id:"delete",label:"Delete"}];function Ce(t){return Me.find(e=>e.id===t)?.label??t}const _a=20;function Aa(t){return new Date(t).toLocaleString(void 0,{day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"})}function Ta(t,e){return t.replace(/\bfor application ([a-z0-9][a-z0-9-]*)/g,(s,i)=>{const a=e.get(i);return a?`for ${a}`:s})}function Ra(t){return t.status==="found"?"Found":t.status==="unsafe"?"Blocked":"Not installed"}function Pa(t){return t.status==="found"?"check-circle":t.status==="unsafe"?"exclamation-triangle":"x-circle"}function Da(t){switch(t){case"override":return"Your override";case"bundled":return"Bundled with the app";case"known":return"Install folder";case"path":return"PATH";default:return""}}const Oa=[{value:"auto",label:"Automatic"},{value:"pdftotext",label:"pdftotext"},{value:"pdfium",label:"Pdfium"}];function _e(t){return t.active==="pdftotext"?"Reading PDFs with pdftotext.":t.active==="pdfium"?"Reading PDFs with Pdfium.":t.message??"PDF reading isn't available. Upload a DOCX or TXT instead."}var Ia=Object.defineProperty,ja=Object.getOwnPropertyDescriptor,nt=(t,e,s,i)=>{for(var a=i>1?void 0:i?ja(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Ia(e,s,a),a};const qa=Y`
  table.tools {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-sm);
    table-layout: fixed;
  }
  table.tools th,
  table.tools td {
    padding: var(--sp-2) var(--sp-3);
    border-bottom: var(--border);
    text-align: left;
    vertical-align: middle;
    line-height: var(--lh);
  }
  table.tools th {
    color: var(--muted);
    font-weight: var(--fw-strong);
  }
  table.tools col.c-tool {
    width: 30%;
  }
  table.tools col.c-status {
    width: 9rem;
  }
  .tool-status {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    white-space: nowrap;
  }
  .tool-status.found {
    color: var(--good, inherit);
  }
  .tool-status.unsafe {
    color: var(--bad);
  }
  .tool-status.missing {
    color: var(--muted);
  }
  /* The path truncates; its tooltip (and a screen reader) has all of it. */
  code.tool-path {
    display: block;
    max-width: 100%;
    min-height: 24px;
    line-height: 24px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    /* Read-only text, not a field: no box. */
    background: none;
    border: 0;
    padding: 0;
    border-radius: var(--radius);
  }
  code.tool-path:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .tool-meta {
    color: var(--muted);
    font-size: var(--fs-xs, var(--fs-sm));
  }
  .tools-wrap {
    overflow-x: auto;
  }
  .pdf-reader {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-2) var(--sp-3);
    margin-top: var(--sp-3);
  }
  .pdf-reader sl-select {
    min-width: 12rem;
  }
  .pdf-reader-status {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: 24px;
    margin: 0;
    color: var(--muted);
  }
  .pdf-reader-status.none {
    color: var(--bad);
  }
  @media (max-width: 599px) {
    table.tools,
    table.tools tbody,
    table.tools tr,
    table.tools td {
      display: block;
    }
    table.tools thead,
    table.tools colgroup {
      display: none;
    }
    table.tools tr {
      padding: var(--sp-2) 0;
      border-bottom: var(--border);
    }
    table.tools td {
      padding: var(--sp-1) 0;
      border: 0;
    }
  }
`;let tt=class extends x{constructor(){super(...arguments),this.active=!1,this.rows=[],this.loading=!1,this.loadError="",this.pdf=null,this.pdfSaving=!1,this.pdfError="",this.ctrl=null,this.pdfCtrl=null,this.sandbox=ue(),this.offSandbox=null,this.rescan=async t=>{const e=await p.tools.rescan({signal:t});this.rows=e.tools,this.loadError="",this.loadPdf();const s=e.tools.filter(i=>i.status==="found").length;return y(`Rescanned. ${s} of ${e.tools.length} tools found.`),e}}createRenderRoot(){return this}willUpdate(t){t.has("active")&&this.active&&(this.load(),this.loadPdf())}connectedCallback(){super.connectedCallback(),this.sandbox=ue(),this.offSandbox=X(t=>this.sandbox=t)}disconnectedCallback(){super.disconnectedCallback(),this.offSandbox?.(),this.offSandbox=null,this.ctrl?.abort(),this.pdfCtrl?.abort()}async loadPdf(){this.pdfCtrl?.abort();const t=new AbortController;this.pdfCtrl=t,this.pdfError="";try{const e=await p.tools.pdfText({signal:t.signal});this.pdfCtrl===t&&(this.pdf=e)}catch(e){if(f(e)||this.pdfCtrl!==t)return;this.pdfError=e instanceof Error?e.message:String(e)}}async savePdf(t){if(!this.pdf||this.sandbox||t===this.pdf.setting)return;this.pdfCtrl?.abort();const e=new AbortController;this.pdfCtrl=e,this.pdfSaving=!0,this.pdfError="";try{const s=await p.tools.savePdfText(t,{signal:e.signal});if(this.pdfCtrl!==e)return;this.pdf=s,y(`Saved. ${_e(s)}`)}catch(s){if(f(s)||this.pdfCtrl!==e)return;this.pdfError=`Couldn't save the PDF text reader. ${s instanceof Error?s.message:String(s)}`}finally{this.pdfCtrl===e&&(this.pdfSaving=!1),this.requestUpdate()}}renderPdfReader(){const t=this.pdf;if(!t&&!this.pdfError)return r`<div class="pdf-reader" data-testid="pdf-reader"><hud-state kind="loading" heading="Checking the PDF text reader…"></hud-state></div>`;const e=t?_e(t):"";return r`<div class="pdf-reader" data-testid="pdf-reader">
      ${t?r`<sl-select
            label="PDF text reader"
            hoist
            size="small"
            data-testid="pdf-reader-select"
            .value=${L(t.setting)}
            ?disabled=${this.pdfSaving||this.sandbox}
            help-text=${this.sandbox?"Locked during a tutorial.":""}
            @sl-change=${s=>{this.savePdf(s.target.value)}}
          >
            ${Oa.map(s=>r`<sl-option value=${s.value}>${s.label}</sl-option>`)}
          </sl-select>`:d}
      <p class="pdf-reader-status ${t&&!t.active?"none":""}" data-testid="pdf-reader-status" role="status">
        ${this.pdfSaving?r`<sl-spinner aria-hidden="true"></sl-spinner>Saving…`:this.pdfError||e}
      </p>
      <hud-info-tip
        label="About the PDF text reader"
        text="The ATS check and resume import read your PDF's text with this. Automatic uses pdftotext when it is installed, else Pdfium. Set RESUME_PDF_BACKEND to override it for one run."
      ></hud-info-tip>
    </div>`}async load(){this.ctrl?.abort();const t=new AbortController;this.ctrl=t,this.loading=!0,this.loadError="";try{const e=await p.tools.status({signal:t.signal});if(this.ctrl!==t)return;this.rows=e.tools}catch(e){if(f(e)||this.ctrl!==t)return;this.loadError=e instanceof Error?e.message:String(e)}finally{this.ctrl===t&&(this.loading=!1)}}renderRow(t){const e=Ra(t),s=t.status==="found"?[Da(t.source),t.version].filter(Boolean).join(" · "):t.detail??"";return r`<tr data-testid="tool-row">
      <th scope="row">${t.label}</th>
      <td>
        <span class="tool-status ${t.status}" data-testid="tool-status"><sl-icon name=${Pa(t)} aria-hidden="true"></sl-icon>${e}</span>
      </td>
      <td>
        ${t.path?r`<sl-tooltip content=${t.path} hoist><code class="tool-path" data-testid="tool-path" tabindex="0">${t.path}</code></sl-tooltip>`:r`<span class="tool-meta">None</span>`}
        ${s?r`<div class="tool-meta">${s}</div>`:d}
      </td>
    </tr>`}render(){let t;return this.loading&&!this.rows.length?t=r`<hud-state kind="loading" data-testid="tools-loading" heading="Looking for local tools…"></hud-state>`:this.loadError&&!this.rows.length?t=r`<hud-error data-testid="tools-error" heading="Couldn't check local tools" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`:t=r`<div class="tools-wrap">
        <table class="tools" data-testid="tools-list" aria-labelledby="h-tools">
          <colgroup><col class="c-tool" /><col class="c-status" /><col /></colgroup>
          <thead>
            <tr><th scope="col">Tool</th><th scope="col">Status</th><th scope="col">Path</th></tr>
          </thead>
          <tbody>
            ${this.rows.map(e=>this.renderRow(e))}
          </tbody>
        </table>
      </div>`,r`<section class="panel" aria-labelledby="h-tools" data-testid="local-tools">
      <h2 id="h-tools">Local tools</h2>
      <p class="hint" data-testid="tools-hint">
        Programs the app runs on this computer.<hud-info-tip
          label="About local tools"
          text="The app runs these programs only from the paths shown. It skips any copy in a folder other users can write to, or owned by another user. Set RESUME_TECTONIC, RESUME_PDFTOTEXT or RESUME_CLAUDE_BIN to choose a path yourself. After installing a tool, press Rescan."
        ></hud-info-tip>
      </p>
      ${t} ${this.renderPdfReader()}
      <div class="actions">
        <hud-busy-button
          data-testid="tools-rescan"
          icon="arrow-clockwise"
          label="Rescan"
          busy-label="Rescanning…"
          ?disabled=${this.loading}
          .action=${this.rescan}
        ></hud-busy-button>
      </div>
    </section>`}};nt([R({type:Boolean})],tt.prototype,"active",2);nt([l()],tt.prototype,"rows",2);nt([l()],tt.prototype,"loading",2);nt([l()],tt.prototype,"loadError",2);nt([l()],tt.prototype,"pdf",2);nt([l()],tt.prototype,"pdfSaving",2);nt([l()],tt.prototype,"pdfError",2);nt([l()],tt.prototype,"sandbox",2);tt=nt([$("hud-settings-local-tools")],tt);var Ba=Object.defineProperty,La=Object.getOwnPropertyDescriptor,M=(t,e,s,i)=>{for(var a=i>1?void 0:i?La(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Ba(e,s,a),a};const Na=Y`
  hud-settings-desktop {
    display: block;
  }
  hud-settings-desktop .restore-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--sp-2);
  }
  hud-settings-desktop .restore-list li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    font-variant-numeric: tabular-nums;
  }
`;let B=class extends x{constructor(){super(...arguments),this.active=!1,this.login=null,this.loginBusy=!1,this.loginError="",this.updates=null,this.updateError="",this.backups=null,this.loadError="",this.picked=null,this.verify=null,this.restoring=!1,this.restoreError="",this.restored="",this.ctrl=null,this.onUpdate=t=>{this.updates=t.detail}}createRenderRoot(){return this}willUpdate(t){t.has("active")&&this.active&&this.load()}connectedCallback(){super.connectedCallback(),window.addEventListener(pe,this.onUpdate)}disconnectedCallback(){super.disconnectedCallback(),window.removeEventListener(pe,this.onUpdate),this.ctrl?.abort()}async load(){this.ctrl?.abort();const t=this.ctrl=new AbortController;this.loadError="",this.backups=null;const[e,s,i]=await Promise.allSettled([st.autostart(t.signal),st.backups(t.signal),st.update(t.signal)]);t.signal.aborted||(this.login=e.status==="fulfilled"?e.value.enabled:null,this.updates=i.status==="fulfilled"?i.value:null,s.status==="fulfilled"?this.backups=s.value.backups:f(s.reason)||(this.backups=[],this.loadError=ys(s.reason)?"":s.reason.message||"Something went wrong."))}async toggleLogin(t){const e=t.currentTarget,s=e.checked;this.loginBusy=!0,this.loginError="";try{this.login=(await st.setAutostart(s)).enabled,y(this.login?"Bullmastiff opens at login.":"Bullmastiff no longer opens at login.")}catch(i){this.loginError=i.message||"Couldn't change Open at login.",e.checked=!s}finally{this.loginBusy=!1}}async toggleUpdates(t){const e=t.currentTarget,s=e.checked;this.updateError="";try{this.updates=await st.setAutoUpdate(s),y(s?"Automatic updates are on.":"Automatic updates are off.")}catch(i){this.updateError=i.message||"Couldn't change automatic updates.",e.checked=!s}}async checkUpdates(){this.updateError="";try{this.updates=await st.checkUpdate()}catch(t){this.updateError=t.message||"Couldn't check for updates."}}async pick(t){this.picked=t,this.restoreError="",this.restored="",this.verify={state:"checking"},await this.updateComplete,this.querySelector("#restore-dialog")?.show();try{const e=await st.verify(t.name);if(this.picked?.name!==t.name)return;this.verify={state:"ok",rows:e.rows,tables:e.tables}}catch(e){if(this.picked?.name!==t.name)return;this.verify={state:"bad",message:e.message||"This backup can't be used."}}}async restore(){const t=this.picked;if(!(!t||this.restoring)){this.restoring=!0,this.restoreError="";try{const e=await st.restore(t.name);this.restored=vs(e.restart),y(this.restored)}catch(e){this.restoreError=e.message||"Couldn't restore the backup."}finally{this.restoring=!1}}}closeDialog(){this.querySelector("#restore-dialog")?.hide()}onRequestClose(t){this.restoring&&t.preventDefault()}renderLogin(){return this.login===null?d:r`<section class="panel" aria-labelledby="h-login" data-testid="desktop-login">
      <h2 id="h-login">This Mac</h2>
      <sl-switch data-testid="open-at-login" .checked=${L(this.login)} ?disabled=${this.loginBusy} @sl-change=${t=>{this.toggleLogin(t)}}
        >Open at login (in the menu bar)</sl-switch
      ><hud-info-tip
        label="About Open at login"
        text="Bullmastiff starts hidden in the menu bar when you log in, so Gmail checks and saved searches keep running. Off by default."
      ></hud-info-tip>
      ${this.loginError?r`<p class="field-error" role="alert">${this.loginError}</p>`:d}
    </section>`}renderUpdates(){const t=this.updates;if(!t)return d;const e=t.state==="checking"||t.state==="downloading"||t.state==="installing";return r`<section class="panel" aria-labelledby="h-updates" data-testid="desktop-updates">
      <h2 id="h-updates">Updates</h2>
      <p class=${t.state==="failed"?"field-error":"note"} role="status" data-testid="update-line">
        ${e?r`<span class="spin" aria-hidden="true"></span>`:d}${bs(t)}
      </p>
      ${t.state==="unavailable"?d:r`<sl-switch data-testid="auto-update" .checked=${L(t.auto)} @sl-change=${s=>{this.toggleUpdates(s)}}>Update automatically</sl-switch
            ><hud-info-tip
              label="About automatic updates"
              text="Every few hours Bullmastiff asks GitHub for a newer version and downloads it. It's installed when you restart to update or quit, never in the middle of your work. Only a version signed by the developer is installed. Nothing about you is sent."
            ></hud-info-tip>
            <div class="actions">
              ${t.state==="ready"?r`<button type="button" class="btn primary" data-testid="update-restart" @click=${()=>{$s()}}>Restart to update</button>`:r`<button type="button" class="btn" data-testid="update-check" ?disabled=${e} @click=${()=>{this.checkUpdates()}}>Check for updates</button>`}
            </div>`}
      ${this.updateError?r`<p class="field-error" role="alert">${this.updateError}</p>`:d}
    </section>`}renderBackups(){let t;return this.backups===null?t=r`<hud-state kind="loading" compact heading="Loading backups…"></hud-state>`:this.loadError?t=r`<hud-error variant="banner" heading="Couldn't list the backups" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`:this.backups.length?t=r`<ul class="restore-list" data-testid="restore-list">
        ${this.backups.map(e=>r`<li>
            <span>${zt(e)}</span>
            <button type="button" class="btn" aria-haspopup="dialog" data-testid="restore-open" @click=${()=>{this.pick(e)}}>
              Restore…<span class="sr-only"> ${zt(e)}</span>
            </button>
          </li>`)}
      </ul>`:t=r`<p class="note" data-testid="restore-empty">No pre-update backups yet.</p>`,r`<section class="panel" aria-labelledby="h-restore" data-testid="restore-panel">
      <h2 id="h-restore">Restore from a pre-update backup</h2>
      <p class="hint">
        Go back to your data as it was before an update.<hud-info-tip
          label="About pre-update backups"
          text="Before an update changes how your data is stored, Bullmastiff saves a checked copy (the four newest are kept, in backups/ in your data folder). Restoring one replaces your current data; the current database is kept in backups/ too. The app then restarts onto the backup."
        ></hud-info-tip>
      </p>
      ${t}
    </section>`}renderDiagnostics(){return r`<section class="panel" aria-labelledby="h-diag" data-testid="diagnostics">
      <h2 id="h-diag">Diagnostics</h2>
      <p class="hint">
        A report for a bug, with private details removed.<hud-info-tip
          label="About the report"
          text="Copies the app version, your OS, the last crash and the end of the log. Email addresses, keys, tokens, app passwords and your home folder name are removed. Nothing is sent: paste it where you choose."
        ></hud-info-tip>
      </p>
      <div class="actions">
        <hud-copy-button data-testid="copy-report" label="Copy report" tooltip="Copy the diagnostics report" .getText=${async()=>(await st.report()).text}></hud-copy-button>
      </div>
    </section>`}renderDialog(){const t=this.picked,e=this.verify,s=e?.state==="ok"&&!this.restored;return r`<sl-dialog id="restore-dialog" data-testid="restore-dialog" label="Restore this backup?" @sl-request-close=${i=>this.onRequestClose(i)}>
      ${t?r`<p>${zt(t)}</p>`:d}
      ${e?.state==="checking"?r`<p role="status"><span class="spin" aria-hidden="true"></span>Checking the backup…</p>`:d}
      ${e?.state==="ok"&&!this.restored?r`<p role="status">Checked: ${e.tables} tables, ${e.rows} rows. Your current data is replaced, and kept in <code>backups/</code>.</p>`:d}
      ${e?.state==="bad"?r`<p class="field-error" role="alert">${e.message}</p>`:d}
      ${this.restoreError?r`<p class="field-error" role="alert">${this.restoreError}</p>`:d}
      ${this.restored?r`<p class="note ok" role="status" data-testid="restore-done">${this.restored}</p>`:d}
      <button slot="footer" type="button" class="btn" ?disabled=${this.restoring} @click=${()=>this.closeDialog()}>${this.restored?"Close":"Keep my data"}</button>
      ${s?r`<button slot="footer" type="button" class="btn danger" data-testid="restore-confirm" ?disabled=${this.restoring} @click=${()=>{this.restore()}}>
            ${this.restoring?r`<span class="spin" aria-hidden="true"></span>Restoring…`:"Restore and restart"}
          </button>`:d}
    </sl-dialog>`}render(){return r`${this.renderLogin()} ${this.renderUpdates()} ${this.renderBackups()} ${this.renderDiagnostics()} ${this.renderDialog()}`}};M([R({type:Boolean})],B.prototype,"active",2);M([l()],B.prototype,"login",2);M([l()],B.prototype,"loginBusy",2);M([l()],B.prototype,"loginError",2);M([l()],B.prototype,"updates",2);M([l()],B.prototype,"updateError",2);M([l()],B.prototype,"backups",2);M([l()],B.prototype,"loadError",2);M([l()],B.prototype,"picked",2);M([l()],B.prototype,"verify",2);M([l()],B.prototype,"restoring",2);M([l()],B.prototype,"restoreError",2);M([l()],B.prototype,"restored",2);B=M([$("hud-settings-desktop")],B);function Fe(t){return t==="ok"?"OK":t==="warn"?"Warning":"Problem"}function Ma(t){return t==="ok"?"check-circle":t==="warn"?"exclamation-triangle":"x-circle"}function Rt(t,e){return`${t} ${e}${t===1?"":"s"}`}function jt(t){return!t.fail&&!t.warn?`All ${Rt(t.ok,"check")} passed`:t.fail?t.warn?`${Rt(t.fail,"problem")}, ${Rt(t.warn,"warning")}`:Rt(t.fail,"problem"):Rt(t.warn,"warning")}function Fa(t){const e=[`Bullmastiff system check ${t.version} (${t.os} ${t.arch})${t.deep?", deep check":""}`,jt(t.summary),""];for(const s of t.checks)e.push(`[${Fe(s.status)}] ${s.label}: ${s.message}${s.path?` (${s.path})`:""}`),s.hint&&e.push(`    Fix: ${s.hint}`);return e.join(`
`)}const Qt={report:(t,e)=>qt("GET",t?"/api/system?deep=1":"/api/system",void 0,{signal:e})};var Ua=Object.defineProperty,Ga=Object.getOwnPropertyDescriptor,Dt=(t,e,s,i)=>{for(var a=i>1?void 0:i?Ga(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Ua(e,s,a),a};const za=Y`
  hud-settings-system {
    display: block;
  }
  hud-settings-system .system-folder {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-3);
  }
  hud-settings-system .system-folder code {
    min-height: 24px;
    line-height: 24px;
    overflow-wrap: anywhere;
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  }
  hud-settings-system .system-summary {
    margin: 0 0 var(--sp-2);
    font-weight: var(--fw-strong);
  }
  hud-settings-system .system-checks {
    list-style: none;
    margin: 0;
    padding: 0;
    font-size: var(--fs-sm);
  }
  hud-settings-system .system-checks li {
    display: grid;
    grid-template-columns: 8rem minmax(0, 1fr);
    gap: var(--sp-1) var(--sp-3);
    padding: var(--sp-2) 0;
    border-bottom: var(--border);
    line-height: var(--lh);
  }
  hud-settings-system .check-status {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: 24px;
    white-space: nowrap;
  }
  hud-settings-system .check-status.warn {
    color: var(--warn, inherit);
  }
  hud-settings-system .check-status.fail {
    color: var(--bad);
  }
  hud-settings-system .check-label {
    font-weight: var(--fw-strong);
  }
  hud-settings-system .check-meta {
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  @media (max-width: 599px) {
    hud-settings-system .system-checks li {
      grid-template-columns: minmax(0, 1fr);
    }
  }
`;let St=class extends x{constructor(){super(...arguments),this.active=!1,this.report=null,this.loading=!1,this.loadError="",this.ctrl=null,this.recheck=async t=>{const e=await Qt.report(!1,t);return this.report=e,this.loadError="",y(`Checked again. ${jt(e.summary)}.`),e},this.deepCheck=async t=>{const e=await Qt.report(!0,t);return this.report=e,this.loadError="",y(`Deep check done. ${jt(e.summary)}.`),e}}createRenderRoot(){return this}willUpdate(t){t.has("active")&&this.active&&!this.report&&this.load()}disconnectedCallback(){super.disconnectedCallback(),this.ctrl?.abort()}async load(){this.ctrl?.abort();const t=this.ctrl=new AbortController;this.loading=!0,this.loadError="";try{const e=await Qt.report(!1,t.signal);if(this.ctrl!==t)return;this.report=e}catch(e){if(f(e)||this.ctrl!==t)return;this.loadError=e instanceof Error?e.message:String(e)}finally{this.ctrl===t&&(this.loading=!1)}}renderCheck(t){return r`<li data-testid="system-check-row" data-check=${t.id}>
      <span class="check-status ${t.status}" data-testid="system-check-status"
        ><sl-icon name=${Ma(t.status)} aria-hidden="true"></sl-icon>${Fe(t.status)}</span
      >
      <div>
        <span class="check-label">${t.label}</span>: ${t.message}
        ${t.path?r`<div class="check-meta"><code>${t.path}</code></div>`:d}
        ${t.hint?r`<div class="check-meta">Fix: ${t.hint}</div>`:d}
      </div>
    </li>`}renderFolder(){const t=this.report?.checks.find(e=>e.id==="data_dir");return t?.path?r`<p class="system-folder" data-testid="system-data-folder">
      <span>Data folder:</span><code>${t.path}</code
      ><hud-copy-button size="sm" variant="ghost" label="Copy path" tooltip="Copy the data folder's path" .text=${t.path}></hud-copy-button>
    </p>`:d}render(){const t=this.report;let e;return this.loading&&!t?e=r`<hud-state kind="loading" compact data-testid="system-loading" heading="Checking this install…"></hud-state>`:this.loadError&&!t?e=r`<hud-error data-testid="system-error" heading="Couldn't run the system check" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`:t?e=r`${this.renderFolder()}
        <p class="system-summary" role="status" data-testid="system-summary">${jt(t.summary)}${t.deep?" (deep check)":""}</p>
        <ul class="system-checks" data-testid="system-checks" aria-label="System checks">
          ${t.checks.map(s=>this.renderCheck(s))}
        </ul>`:e=d,r`<section class="panel" aria-labelledby="h-system" data-testid="system-check">
      <h2 id="h-system">System check</h2>
      <p class="hint">
        Folders, tools and services this app uses.<hud-info-tip
          label="About the system check"
          text="The same report as the resume doctor command. It never shows email addresses, keys or tokens, and shows your home folder as ~. The deep check also builds a 1-page sample PDF, which can take a minute the first time."
        ></hud-info-tip>
      </p>
      ${e}
      <div class="actions">
        <hud-copy-button data-testid="system-copy" label="Copy report" tooltip="Copy the system check as text" .getText=${t?()=>Fa(t):null}></hud-copy-button>
        <hud-busy-button data-testid="system-recheck" icon="arrow-clockwise" label="Check again" busy-label="Checking…" ?disabled=${this.loading} .action=${this.recheck}></hud-busy-button>
        <hud-busy-button
          data-testid="system-deep"
          icon="activity"
          label="Run deep check"
          busy-label="Building a sample…"
          cancellable
          ?disabled=${this.loading}
          .action=${this.deepCheck}
        ></hud-busy-button>
      </div>
    </section>`}};Dt([R({type:Boolean})],St.prototype,"active",2);Dt([l()],St.prototype,"report",2);Dt([l()],St.prototype,"loading",2);Dt([l()],St.prototype,"loadError",2);St=Dt([$("hud-settings-system")],St);var Ha=Object.defineProperty,Wa=Object.getOwnPropertyDescriptor,Nt=(t,e,s,i)=>{for(var a=i>1?void 0:i?Wa(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Ha(e,s,a),a};const Ka=Y`
  .about-list {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: var(--sp-2) var(--sp-4);
    margin: 0;
  }
  .about-list dt {
    color: var(--muted);
  }
  .about-list dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  /* 24px targets (WCAG 2.5.8), like every other control in Settings. */
  .about-list a {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: 24px;
  }
  .about-list dt,
  .about-list dd {
    line-height: 24px;
  }
  @media (max-width: 599px) {
    .about-list {
      grid-template-columns: minmax(0, 1fr);
      row-gap: 0;
    }
    .about-list dd + dt {
      margin-top: var(--sp-2);
    }
  }
`;let Pt=class extends x{constructor(){super(...arguments),this.about=null,this.loading=!1,this.error="",this.ctrl=null}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),this.about||this.load()}disconnectedCallback(){super.disconnectedCallback(),this.ctrl?.abort()}async load(){this.ctrl?.abort();const t=new AbortController;this.ctrl=t,this.loading=!0,this.error="";try{const e=await qt("GET","/api/about",void 0,{signal:t.signal});this.ctrl===t&&(this.about=e)}catch(e){if(f(e)||this.ctrl!==t)return;this.error=e instanceof Error&&e.message?e.message:"Something went wrong"}finally{this.ctrl===t&&(this.loading=!1)}}renderBody(){if(this.loading)return r`<hud-state kind="loading" compact heading="Loading app details…"></hud-state>`;if(this.error||!this.about)return r`<hud-error data-testid="about-error" heading="Couldn't load app details" message=${this.error} @hud-retry=${()=>{this.load()}}></hud-error>`;const t=this.about;return r`<dl class="about-list">
      <dt>Version</dt>
      <dd data-testid="about-version">${t.version}</dd>
      <dt>License</dt>
      <dd data-testid="about-license">${t.license}</dd>
      <dt>Notices</dt>
      <dd>
        <a data-testid="about-notices" href=${t.notices} target="_blank" rel="noopener noreferrer"
          >Third-party notices<sl-icon name="box-arrow-up-right" label="opens in a new tab"></sl-icon
        ></a>
      </dd>
      <dt>Source</dt>
      <dd data-testid="about-source">
        ${t.source?r`<a data-testid="about-source-link" href=${t.source} target="_blank" rel="noopener noreferrer">${t.source.replace(/^https?:\/\//,"")}</a>`:r`Not public yet`}
      </dd>
      <dt>Security</dt>
      <dd data-testid="about-security">
        GitHub private vulnerability reporting<hud-info-tip label="How to report a security issue" text=${t.security}></hud-info-tip>
      </dd>
    </dl>`}render(){return r`<section class="panel" aria-labelledby="h-about" aria-busy=${this.loading?"true":"false"}>
      <h2 id="h-about">About</h2>
      ${this.renderBody()}
    </section>`}};Nt([l()],Pt.prototype,"about",2);Nt([l()],Pt.prototype,"loading",2);Nt([l()],Pt.prototype,"error",2);Pt=Nt([$("hud-settings-about")],Pt);var Ya=Object.defineProperty,Va=Object.getOwnPropertyDescriptor,lt=(t,e,s,i)=>{for(var a=i>1?void 0:i?Va(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Ya(e,s,a),a};const Ja=[["applications","Applications"],["documents","Generated documents"],["letters","Recommendation letters"],["contacts","Contacts"]];function Ae(t){return t instanceof ct&&t.status===413?"This backup is larger than 2 GB, so it can’t be imported.":t instanceof Error?t.message:String(t)}let et=class extends x{constructor(){super(...arguments),this.disabled=!1,this.step="pick",this.pct=0,this.found=null,this.savedTo="",this.error="",this.ctrl=null}createRenderRoot(){return this}disconnectedCallback(){super.disconnectedCallback(),this.ctrl?.abort()}open(){this.step="pick",this.error="",this.found=null,this.dialog.show()}async check(t){const e=this.ctrl=new AbortController;this.step="checking",this.pct=0,this.error="";try{if(this.found=await p.privacy.importCheck(t,{signal:e.signal,onProgress:s=>this.pct=s}),e.signal.aborted)return;this.step="preview",y("The backup is ready to import. Nothing has changed yet.")}catch(s){if(this.ctrl!==e)return;this.step="pick",f(s)||(this.error=Ae(s))}}async replace(){if(!(!this.found||this.step!=="preview")){this.step="replacing",this.error="";try{this.savedTo=(await p.privacy.importReplace(this.found.id)).before,this.step="done",y("Your data was replaced.")}catch(t){this.error=Ae(t),this.step=t instanceof ct&&t.status===409?"preview":"pick"}await this.updateComplete,this.querySelector('[data-testid="import-reload"], [data-testid="import-replace"], [data-testid="import-choose"]')?.focus()}}onRequestClose(t){(this.step==="replacing"||this.step==="done")&&t.preventDefault()}onAfterHide(t){t.target===this.dialog&&(this.ctrl?.abort(),this.ctrl=null,this.found&&p.privacy.importForget().catch(()=>{}),this.found=null,this.step="pick",this.querySelector('[data-testid="import-open"]')?.focus())}renderPreview(t){const e=t.made_ms?new Date(t.made_ms).toLocaleString(void 0,{dateStyle:"medium",timeStyle:"short"}):"";return r`<p>
        Backup${t.name?r` of <strong>${t.name}</strong>`:d}${e?r`, made ${e}`:d}.
      </p>
      <table class="audit import-compare" data-testid="import-preview">
        <thead>
          <tr><td></td><th scope="col">Here now</th><th scope="col">In the backup</th></tr>
        </thead>
        <tbody>
          ${Ja.map(([s,i])=>r`<tr><th scope="row">${i}</th><td>${t.now[s]}</td><td>${t.backup[s]}</td></tr>`)}
        </tbody>
      </table>
      <p><strong>Importing replaces everything in the app</strong>, your profile and settings too.</p>
      <p class="hint">
        What you have now is saved to a file first.<hud-info-tip
          in-modal
          label="About importing"
          text="Passwords and API keys are not in backups: on another computer, connect Gmail and AI again. Found jobs come back with the next search."
        ></hud-info-tip>
      </p>`}renderBody(){if(this.step==="done")return r`<div role="status" data-testid="import-done">
          <p><strong>Your data was replaced.</strong> What you had before is saved here; import that file to go back:</p>
          <p class="backup-path"><code>${this.savedTo}</code></p>
        </div>
        <button slot="footer" type="button" class="btn primary" data-testid="import-reload" @click=${()=>location.reload()}>Reload the app</button>`;const t=this.step==="checking"||this.step==="replacing",e=this.found&&this.step!=="pick"&&this.step!=="checking";return r`${e&&this.found?this.renderPreview(this.found):r`<p>Choose a file made with <strong>Export my data</strong>. You see what is in it before anything changes.</p>`}
      <p class="hint" role="status">${this.step==="checking"?this.pct<100?`Reading the file… ${this.pct}%`:"Checking the backup…":""}</p>
      ${this.error?r`<hud-error data-testid="import-error" heading="Nothing was imported" message=${this.error} no-retry></hud-error>`:d}
      <button slot="footer" type="button" class="btn ghost" data-testid="import-cancel" ?disabled=${this.step==="replacing"} @click=${()=>{this.dialog.hide()}}>
        ${e?"Keep my data":"Cancel"}
      </button>
      ${e?r`<button slot="footer" type="button" class="btn danger solid" data-testid="import-replace" aria-busy=${t?"true":"false"} ?disabled=${t} @click=${()=>{this.replace()}}>
            ${t?r`<span class="spin" aria-hidden="true"></span>Saving yours, then importing…`:"Replace my data"}
          </button>`:r`<button slot="footer" type="button" class="btn primary" data-testid="import-choose" aria-busy=${t?"true":"false"} ?disabled=${t} @click=${()=>this.input.click()}>
            ${t?r`<span class="spin" aria-hidden="true"></span>Checking…`:"Choose a file…"}
          </button>`}`}render(){return r`<button type="button" class="btn" data-testid="import-open" aria-haspopup="dialog" ?disabled=${this.disabled} @click=${()=>this.open()}>
        <sl-icon name="upload" aria-hidden="true"></sl-icon>Import data…
      </button>
      <input
        type="file"
        hidden
        accept=".zip,application/zip"
        aria-label="Backup file"
        data-testid="import-file"
        @change=${t=>{const e=t.target,s=e.files?.[0];e.value="",s&&this.check(s)}}
      />
      <sl-dialog
        id="import-dialog"
        class=${this.step==="done"?"done":""}
        label=${this.step==="done"?"Import finished":"Import data"}
        @sl-request-close=${t=>this.onRequestClose(t)}
        @sl-after-hide=${t=>this.onAfterHide(t)}
        >${this.renderBody()}</sl-dialog
      >`}};lt([R({type:Boolean})],et.prototype,"disabled",2);lt([l()],et.prototype,"step",2);lt([l()],et.prototype,"pct",2);lt([l()],et.prototype,"found",2);lt([l()],et.prototype,"savedTo",2);lt([l()],et.prototype,"error",2);lt([Lt("sl-dialog")],et.prototype,"dialog",2);lt([Lt('input[type="file"]')],et.prototype,"input",2);et=lt([$("hud-settings-import")],et);var Xa=Object.defineProperty,Qa=Object.getOwnPropertyDescriptor,P=(t,e,s,i)=>{for(var a=i>1?void 0:i?Qa(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&Xa(e,s,a),a};const Za=Y`
  .audit-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: var(--sp-3);
    margin-bottom: var(--sp-3);
  }
  .audit-bar sl-select {
    width: 220px;
    max-width: 100%;
  }
  .audit-wrap {
    overflow-x: auto;
  }
  table.audit {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-sm);
  }
  table.audit th,
  table.audit td {
    padding: var(--sp-2) var(--sp-3);
    border-bottom: var(--border);
    text-align: left;
    /* Polish G7 (p6-17): one baseline per row, the kind chip included. */
    vertical-align: middle;
    line-height: var(--lh);
  }
  table.audit th {
    color: var(--muted);
    font-weight: var(--fw-strong);
  }
  table.audit td.when {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
  table.audit td.kind {
    white-space: nowrap;
  }
  /* no-hidden-text (D3): long URLs and addresses in a summary wrap at every width, so the table
     fits its box and Result (Failed) stays in view. */
  table.audit td.what {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .outcome-failed {
    color: var(--bad);
  }
  /* Polish G7 (p6-1): below 600 each entry is a card: when and kind on top, then what happened. */
  @media (max-width: 599px) {
    table.audit,
    table.audit tbody,
    table.audit tr,
    table.audit td {
      display: block;
    }
    table.audit thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    table.audit tr {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: var(--sp-1) var(--sp-2);
      align-items: center;
      padding: var(--sp-3);
      border: var(--border);
      border-radius: var(--radius);
    }
    table.audit tr + tr {
      margin-top: var(--sp-2);
    }
    table.audit td {
      padding: 0;
      border: 0;
    }
    table.audit td.what {
      grid-column: 1 / -1;
    }
    table.audit td.result {
      grid-column: 1 / -1;
      color: var(--muted);
    }
    table.audit td.result::before {
      content: 'Result: ';
    }
    table.audit td.result.outcome-failed {
      color: var(--bad);
    }
  }
  .danger-zone {
    border-color: rgb(var(--bad-rgb) / 0.5);
  }
  /* Your data and Delete everything side by side, as wide together as the audit log (audit round 8, V8). */
  .privacy-cards {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-4);
    align-items: stretch;
    margin-bottom: var(--sp-4);
  }
  /* Polish G7 (p6-16), F3 (q6-3): the cards share rows (subgrid): title, hint, actions, then the result
     under its button. Both buttons sit on one line even when an export result or error shows. */
  .privacy-cards > .panel {
    display: grid;
    grid-row: span 5;
    grid-template-rows: subgrid;
    row-gap: 0;
    align-content: start;
    margin: 0;
  }
  .privacy-cards > .panel > .actions {
    margin-top: 0;
    padding-top: var(--sp-3);
  }
  .privacy-cards .hint {
    max-width: 70ch;
  }
  @media (max-width: 959px) {
    .privacy-cards {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .export-error {
    margin-top: var(--sp-3);
  }
  #delete-form > :first-child {
    margin-top: 0;
  }
  /* p6-2: the list's bullets sit inside the dialog's text column. */
  .delete-list {
    margin: var(--sp-2) 0 var(--sp-3);
    padding-inline-start: var(--sp-5);
  }
  .delete-list li + li {
    margin-top: var(--sp-1);
  }
  /* p6-3: the note's icon sits on its first line, the hint clears the field. */
  #delete-form .alert {
    align-items: flex-start;
    flex-wrap: nowrap;
    margin: var(--sp-3) 0 var(--sp-4);
  }
  #delete-form .alert > sl-icon {
    flex: none;
    margin-top: calc((1lh - 1em) / 2);
  }
  #delete-form .field {
    margin-top: 0;
  }
  /* p7-8: the hint clears the field; the footer clears the form. */
  #delete-form .field-help {
    margin-top: var(--sp-1);
  }
  #delete-form hud-error {
    display: block;
    margin-top: var(--sp-3);
  }
  /* D8 (width, a right-aligned footer with a gap) comes from sl-parts; Keep my data (ghost) first and
     Delete everything (danger) last. The footer clears the form. */
  #delete-dialog::part(footer) {
    padding-top: var(--sp-3);
  }
  #import-dialog::part(footer) {
    padding-top: var(--sp-3);
  }
  table.import-compare {
    margin: var(--sp-3) 0;
  }
  table.import-compare td {
    font-variant-numeric: tabular-nums;
  }
  /* The compare table is small enough to stay a table on a phone. */
  @media (max-width: 599px) {
    table.import-compare,
    table.import-compare thead {
      display: table;
      position: static;
      clip-path: none;
      width: 100%;
      height: auto;
    }
    table.import-compare thead {
      display: table-header-group;
    }
    table.import-compare tbody {
      display: table-row-group;
    }
    table.import-compare tr {
      display: table-row;
    }
    table.import-compare td {
      display: table-cell;
      padding: var(--sp-2);
    }
  }
  .backup-path {
    overflow-wrap: anywhere;
  }
  /* Once deleted the dialog can't be dismissed ("Set up again" is the way on): no close button. */
  sl-dialog.done::part(close-button) {
    display: none;
  }
`,tr=[Ji,Za,qa,za,Na,Ka];let E=class extends x{constructor(){super(...arguments),this.active=!1,this.exported="",this.exportedDemo=!1,this.tutorial=new ft(this,W.active),this.offSandbox=null,this.exportError="",this.jobs=new Map,this.entries=[],this.cursor=null,this.kind="",this.loading=!1,this.loadingMore=!1,this.loadError="",this.phrase="",this.deleting=!1,this.deleteError="",this.deleted=null,this.ctrl=null,this.startingOver=!1,this.exportAction=async t=>{this.exported="",this.exportedDemo=!1,this.exportError="";const e=await p.privacy.exportAll({signal:t}),s=e.tutorial===!0;return s||Ns(e.blob,e.filename),this.exportedDemo=s,e.filename}}createRenderRoot(){return this}willUpdate(t){t.has("active")&&(this.active?this.load():(this.exportError="",this.exported=""))}connectedCallback(){super.connectedCallback(),this.offSandbox=X(()=>{this.exported="",this.exportedDemo=!1,this.exportError="",this.phrase="",this.deleteError="",this.deleted||this.dialog?.hide(),this.active&&this.load()})}disconnectedCallback(){super.disconnectedCallback(),this.ctrl?.abort(),this.offSandbox?.()}async load(t=!1){this.ctrl?.abort();const e=new AbortController;this.ctrl=e,t?this.loadingMore=!0:(this.loading=!0,this.entries=[],this.cursor=null),this.loadError="",t||this.loadJobs(e.signal);try{const s=await p.privacy.auditLog({kind:this.kind||void 0,limit:_a,cursor:t?this.cursor:null},{signal:e.signal});if(this.ctrl!==e)return;this.entries=t?[...this.entries,...s.entries]:s.entries,this.cursor=s.next_cursor,t&&y(`${s.entries.length} more audit entries`)}catch(s){if(f(s)||this.ctrl!==e)return;this.loadError=s instanceof Error?s.message:String(s)}finally{this.ctrl===e&&(this.loading=!1,this.loadingMore=!1)}}async loadJobs(t){try{const e=await p.applications.list({signal:t});this.jobs=new Map(e.map(s=>[s.id,s.job]))}catch{}}setKind(t){this.kind=t,this.load()}onExportFailed(t){const e=t.detail;this.exportError=e instanceof Error&&e.message?e.message:"Something went wrong"}async retryExport(){this.exportError="",this.exportBtn.run(),await this.updateComplete,this.exportBtn.focusMain()}async dismissExportError(){this.exportError="",await this.updateComplete,this.exportBtn.focusMain()}onExported(t){this.exported=t.detail,y(this.exportedDemo?`Tutorial: the demo bundle ${t.detail} is ready. Nothing was saved to your Downloads folder.`:`Exported. ${t.detail} was saved to your Downloads folder.`),this.load(),this.updateComplete.then(()=>A("settings:exported"))}openDelete(){this.phrase="",this.deleteError="",this.deleted=null,this.startingOver=!1,this.dialog.show()}async confirmDelete(t){if(t?.preventDefault(),!(this.deleting||!Se(this.phrase)||W.active.get())){this.deleting=!0,this.deleteError="";try{const e=await p.privacy.deleteAll(ie);this.deleted={backup:e.backup,...e.warning?{warning:e.warning}:{}},y(`All your data was deleted. A backup was saved first in ${e.backup}.`),await this.updateComplete,this.querySelector('[data-testid="delete-continue"]')?.focus()}catch(e){this.deleteError=e instanceof Error?e.message:String(e)}finally{this.deleting=!1}}}startOver(){this.startingOver=!0,this.deleted=null,this.dialog.hide(),this.exported="",this.entries=[],at(rt.dataDeleted)}onRequestClose(t){(this.deleting||this.deleted)&&t.preventDefault()}onAfterHide(t){if(t.target!==this.dialog||this.startingOver)return;const e=ws();let s=!1;for(let i=e;i&&!s;i=i.parentElement??i.getRootNode().host??null)s=i===this.dialog;e&&e!==document.body&&e.isConnected&&!s||this.querySelector('[data-testid="delete-open"]')?.focus()}renderAudit(){let t;return this.loading?t=r`<hud-state kind="loading" data-testid="audit-loading" heading="Loading the audit log…"></hud-state>`:this.loadError&&!this.entries.length?t=r`<hud-error data-testid="audit-error" heading="Couldn't load the audit log" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`:this.entries.length?t=r`<div class="audit-wrap">
          <table class="audit" aria-labelledby="h-audit" aria-describedby="audit-hint">
            <thead>
              <tr><th scope="col">When</th><th scope="col">Kind</th><th scope="col">What happened</th><th scope="col">Result</th></tr>
            </thead>
            <tbody>
              ${this.entries.map(e=>r`<tr data-testid="audit-row">
                  <td class="when"><time datetime=${new Date(e.at_ms).toISOString()}>${Aa(e.at_ms)}</time></td>
                  <td class="kind"><hud-chip tone=${e.kind==="delete"?"bad":e.kind==="send"?"accent":"neutral"}>${Ce(e.kind)}</hud-chip> ${Ie(e,"audit entry")}</td>
                  <td class="what">${Ta(e.summary,this.jobs)}${e.auto?r` <hud-chip tone="neutral" data-testid="audit-auto">Auto-accepted</hud-chip>`:d}</td>
                  <td class="result ${e.outcome==="failed"?"outcome-failed":""}">${e.outcome==="ok"?"Done":e.outcome==="pending"?"Started":"Failed"}</td>
                </tr>`)}
            </tbody>
          </table>
        </div>
        ${this.loadError?r`<hud-error data-testid="audit-error" heading="Couldn't load more" message=${this.loadError} @hud-retry=${()=>{this.load(!0)}}></hud-error>`:d}
        ${this.cursor?r`<div class="actions">
              <button type="button" class="btn" data-testid="audit-more" aria-busy=${this.loadingMore?"true":"false"} ?disabled=${this.loadingMore} @click=${()=>{this.load(!0)}}>
                ${this.loadingMore?r`<span class="spin" aria-hidden="true"></span>Loading…`:"Load more"}
              </button>
            </div>`:d}`:t=r`<div class="empty" data-testid="audit-empty">
        <p>${this.kind?`No ${Ce(this.kind).toLowerCase()} entries yet.`:"Nothing recorded yet. Sends, approvals, profile edits, imports, exports and deletions show up here."}</p>
      </div>`,r`<section class="panel" aria-labelledby="h-audit">
      <h2 id="h-audit">Audit log</h2>
      <p class="hint" id="audit-hint">
        What the app sent or changed for you, newest first.<hud-info-tip
          label="About the audit log"
          text="What the app sent or changed for you, newest first. It records what happened and when, never message bodies, contact details or keys. It can't be edited; it is cleared only by Delete everything."
        ></hud-info-tip>
      </p>
      <div class="audit-bar">
        <sl-select
          id="audit-kind"
          label="Show"
          hoist
          data-testid="audit-kind"
          data-tutorial="privacy-audit-kind"
          .value=${this.kind||"all"}
          @sl-change=${e=>{const s=Et(e);this.setKind(s==="all"?"":s)}}
        >
          <sl-option value="all">Everything</sl-option>
          ${Me.map(e=>r`<sl-option value=${e.id}>${e.label}</sl-option>`)}
        </sl-select>
      </div>
      ${t}
    </section>`}renderDeleteDialog(){const t=Se(this.phrase),e=this.tutorial.value,s=this.deleted?r`<div data-testid="delete-done" role="status">
            <p><strong>Everything was deleted.</strong> A backup of your data was saved first, in your data folder under <code>backups</code>:</p>
            <p class="backup-path"><code>${this.deleted.backup}</code></p>
            <p class="hint">Keep it if you may want your data back; delete the folder yourself when you don't. Your uploaded resumes were removed. Your profile file and built PDFs stay on disk.</p>
            ${this.deleted.warning?r`<p class="field-error">${this.deleted.warning}</p>`:d}
          </div>
          <button slot="footer" type="button" class="btn primary" data-testid="delete-continue" @click=${()=>this.startOver()}>Set up again</button>`:r`<form id="delete-form" novalidate @submit=${i=>{this.confirmDelete(i)}}>
            <p>This removes all your data from the app:</p>
            <ul class="delete-list">
              <li>applications, notes and their history</li>
              <li>jobs, matches, feedback and saved searches</li>
              <li>outreach emails, contacts, letters and generated documents</li>
              <li>chats, overrides, settings and your account (you set it up again)</li>
              <li>the resumes you uploaded in Settings → Profile → Your links and resume</li>
              <li>the auto-apply browser profile and confirmation screenshots</li>
            </ul>
            <p class="alert info"><sl-icon name="info-circle" aria-hidden="true"></sl-icon><span><strong>A backup is made first.</strong> The database, a full export and your profile are copied to <code>backups/</code> in your data folder before anything is deleted. If the backup fails, nothing is deleted.</span></p>
            <div class="field">
            <label class="field-label" for="delete-phrase">Type <code>${ie}</code> to confirm</label>
            <input
              id="delete-phrase"
              class="field-input"
              data-testid="delete-phrase"
              data-tutorial="privacy-delete-phrase"
              autocomplete="off"
              spellcheck="false"
              autofocus
              aria-describedby="delete-phrase-hint"
              .value=${this.phrase}
              ?disabled=${this.deleting}
              @input=${i=>this.phrase=i.target.value}
            />
            <p class="field-help" id="delete-phrase-hint">
              ${e?t?"Phrase matches. In real use the Delete button now turns on; in a tutorial it stays off, so nothing can be deleted. Press Keep my data.":"In a tutorial, Delete everything stays off even when the phrase matches: nothing can be deleted here.":t?"Confirmed. The Delete button is now enabled.":"The Delete button stays off until the phrase matches exactly."}
            </p>
            </div>
            ${this.deleteError?r`<hud-error data-testid="delete-error" heading="Nothing was deleted" message=${this.deleteError} @hud-retry=${()=>{this.confirmDelete()}}></hud-error>`:d}
          </form>
          <button slot="footer" type="button" class="btn ghost" data-testid="delete-cancel" data-tutorial="privacy-keep" ?disabled=${this.deleting} @click=${()=>{this.dialog.hide()}}>Keep my data</button>
          <button
            slot="footer"
            type="button"
            class="btn danger ${t&&!this.deleting&&!e?"solid armed":""}"
            data-testid="delete-confirm"
            aria-busy=${this.deleting?"true":"false"}
            aria-describedby="delete-phrase-hint"
            ?disabled=${!t||this.deleting||e}
            @click=${i=>{this.confirmDelete(i)}}
          >
            ${this.deleting?r`<span class="spin" aria-hidden="true"></span>Backing up, then deleting…`:e?"Delete everything (tutorial: disabled)":"Delete everything"}
          </button>`;return r`<sl-dialog
      id="delete-dialog"
      data-testid="delete-dialog"
      class=${this.deleted?"done":""}
      label=${this.deleted?"Everything deleted":"Delete everything?"}
      @sl-request-close=${i=>this.onRequestClose(i)}
      @sl-after-hide=${i=>this.onAfterHide(i)}
      >${s}</sl-dialog
    >`}render(){return r`<div class="privacy-cards"><section class="panel" aria-labelledby="h-export" data-tutorial="privacy-export">
        <h2 id="h-export">Your data</h2>
        <p class="hint">
          Stays on this computer; passwords and keys are never exported.<hud-info-tip
            label="About the export"
            text="Everything the app keeps is on this computer. Export it as one file with your profile, applications, letters, saved job descriptions and PDFs, and import that file here or on another computer. Found jobs are left out, because the app finds them again. Passwords, API keys and tokens are never included."
          ></hud-info-tip>
        </p>
        <!-- While the failure shows, its Retry is the one way to try again (audit round 8, V4). -->
        <div class="actions" ?hidden=${!!this.exportError}>
          <hud-busy-button
            data-testid="export-btn"
            variant="primary"
            icon="download"
            label="Export my data"
            busy-label="Exporting…"
            cancellable
            no-inline-error
            .action=${this.exportAction}
            @hud-done=${t=>this.onExported(t)}
            @hud-error=${t=>this.onExportFailed(t)}
          ></hud-busy-button>
          <hud-settings-import ?disabled=${this.tutorial.value}></hud-settings-import>
        </div>
        ${this.exportError?r`<hud-error
              class="export-error"
              variant="banner"
              data-testid="export-error"
              heading="Couldn't export your data"
              message=${this.exportError}
              @hud-retry=${()=>{this.retryExport()}}
              @hud-dismiss=${()=>this.dismissExportError()}
            ></hud-error>`:d}
        ${this.exported?this.exportedDemo?r`<p class="note ok" data-testid="export-done" role="status">Tutorial: the demo bundle <code>${this.exported}</code> is ready. It holds only demo data, and nothing was saved to your Downloads folder.</p>`:r`<p class="note ok" data-testid="export-done" role="status">Exported <code>${this.exported}</code>. Your browser saved it to your Downloads folder.</p>`:d}
      </section>
      <section class="panel danger-zone" aria-labelledby="h-delete">
        <h2 id="h-delete">Delete everything</h2>
        <p class="hint">
          Remove all your data and start over.<hud-info-tip
            label="About Delete everything"
            text="Remove all your data from the app and start over. A backup is made first. You confirm by typing a phrase."
          ></hud-info-tip>
        </p>
        <div class="actions">
          <button type="button" class="btn danger" data-testid="delete-open" data-tutorial="privacy-delete-open" aria-haspopup="dialog" @click=${()=>this.openDelete()}>
            <sl-icon name="trash3" aria-hidden="true"></sl-icon>Delete everything…
          </button>
        </div>
      </section></div>
      <hud-settings-local-tools .active=${this.active}></hud-settings-local-tools>
      <hud-settings-system .active=${this.active}></hud-settings-system>
      <hud-settings-desktop .active=${this.active}></hud-settings-desktop>
      ${this.renderAudit()}
      <hud-settings-about></hud-settings-about>
      ${this.renderDeleteDialog()}`}};P([R({type:Boolean})],E.prototype,"active",2);P([l()],E.prototype,"exported",2);P([l()],E.prototype,"exportedDemo",2);P([l()],E.prototype,"exportError",2);P([l()],E.prototype,"jobs",2);P([l()],E.prototype,"entries",2);P([l()],E.prototype,"cursor",2);P([l()],E.prototype,"kind",2);P([l()],E.prototype,"loading",2);P([l()],E.prototype,"loadingMore",2);P([l()],E.prototype,"loadError",2);P([l()],E.prototype,"phrase",2);P([l()],E.prototype,"deleting",2);P([l()],E.prototype,"deleteError",2);P([l()],E.prototype,"deleted",2);P([Lt("#delete-dialog")],E.prototype,"dialog",2);P([Lt('[data-testid="export-btn"]')],E.prototype,"exportBtn",2);E=P([$("hud-settings-privacy")],E);var er=Object.defineProperty,sr=Object.getOwnPropertyDescriptor,Ot=(t,e,s,i)=>{for(var a=i>1?void 0:i?sr(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(a=(i?n(e,s,a):n(a))||a);return i&&a&&er(e,s,a),a};let gt=class extends je{constructor(){super(...arguments),this.tab="account",this.visited=[],this.visit=0,this.shown=!0,this.hiddenWatch=new MutationObserver(()=>{this.shown=!this.hidden}),this.rowWatch=null}connectedCallback(){super.connectedCallback(),this.shown=!this.hidden,this.hiddenWatch.observe(this,{attributes:!0,attributeFilter:["hidden"]})}disconnectedCallback(){super.disconnectedCallback(),this.hiddenWatch.disconnect(),this.rowWatch?.disconnect(),this.rowWatch=null}willUpdate(t){if(t.has("route")){const e=this.route[0];ks(e)&&(this.tab=e),this.visit++}this.visited.includes(this.tab)||(this.visited=[...this.visited,this.tab])}updated(t){super.updated(t);const e=this.renderRoot.querySelector(".tabs");if(e&&!this.rowWatch&&(this.rowWatch=new ResizeObserver(()=>this.syncFade(e)),this.rowWatch.observe(e)),t.has("tab")||t.has("route")||t.has("shown")){const s=this.renderRoot.querySelector(`#stab-btn-${this.tab}`);s&&e&&e.scrollWidth>e.clientWidth&&(e.scrollLeft=s.offsetLeft-e.offsetLeft-(e.clientWidth-s.offsetWidth)/2)}e&&this.syncFade(e)}syncFade(t){const e=t.scrollLeft>1,s=t.scrollLeft+t.clientWidth<t.scrollWidth-1;t.dataset.more=e&&s?"both":e?"start":s?"end":""}focusHeading(){if(this.route[0]==="connections"&&this.route[1]==="gmail"){this.updateComplete.then(()=>this.renderRoot.querySelector("hud-settings-connections")?.focusGmail());return}super.focusHeading()}select(t,e=!1){this.tab=t;const s=`#settings-${t}`;location.hash!==s&&history.replaceState(null,"",s),e&&this.updateComplete.then(()=>this.renderRoot.querySelector(`#stab-btn-${t}`)?.focus())}onTabKey(t,e){const s=Ht.map(o=>o.id),i=s.indexOf(e),a=t.key==="ArrowRight"?s[(i+1)%s.length]:t.key==="ArrowLeft"?s[(i+s.length-1)%s.length]:t.key==="Home"?s[0]:t.key==="End"?s[s.length-1]:void 0;a&&(t.preventDefault(),this.select(a,!0))}panel(t){const e=t===this.tab;switch(t){case"account":return r`<hud-settings-account></hud-settings-account>`;case"profile":return r`<hud-settings-profile .active=${e}></hud-settings-profile>`;case"resume":return r`<hud-settings-resume-defaults .active=${e}></hud-settings-resume-defaults>`;case"connections":return r`<hud-settings-connections .active=${e} .fromOutreach=${this.route[0]==="connections"&&this.route[1]==="gmail"}></hud-settings-connections>`;case"sources":return r`<hud-settings-sources .active=${e}></hud-settings-sources>`;case"preferences":return r`<hud-settings-preferences .active=${e} .visit=${this.visit}></hud-settings-preferences>`;case"saved":return r`<hud-settings-saved .active=${e}></hud-settings-saved>`;case"learning":return r`<hud-settings-learning .active=${e}></hud-settings-learning>`;case"privacy":return r`<hud-settings-privacy .active=${e&&this.shown}></hud-settings-privacy>`}}render(){return r`<div class="stage-head"><h1 tabindex="-1">Settings</h1><hud-learn-this area="settings-${this.tab}"></hud-learn-this></div>
      <hud-tutorial-nudge area="settings-${this.tab}"></hud-tutorial-nudge>
      <div class="tabs" role="tablist" aria-label="Settings" @scroll=${t=>this.syncFade(t.currentTarget)}>
        ${Ht.map(t=>r`<button
            type="button"
            role="tab"
            class="tab"
            id="stab-btn-${t.id}"
            data-testid="stab-${t.id}"
            aria-selected=${t.id===this.tab?"true":"false"}
            aria-controls="stab-panel-${t.id}"
            tabindex=${t.id===this.tab?0:-1}
            @click=${()=>this.select(t.id)}
            @keydown=${e=>this.onTabKey(e,t.id)}
            aria-label=${"short"in t?t.label:d}
          >
            ${"short"in t?r`<span class="tl">${t.label}</span><span class="ts" aria-hidden="true">${t.short}</span>`:t.label}
          </button>`)}
      </div>
      ${Ht.map(t=>r`<div
          role="tabpanel"
          id="stab-panel-${t.id}"
          aria-labelledby="stab-btn-${t.id}"
          data-testid=${t.id==="profile"?"view-profile":`stab-panel-${t.id}`}
          ?hidden=${t.id!==this.tab}
        >
          ${this.visited.includes(t.id)?this.panel(t.id):d}
        </div>`)}`}};gt.styles=[je.styles,xs,Ss,tr,Ti,Si,Cs];Ot([l()],gt.prototype,"tab",2);Ot([l()],gt.prototype,"visited",2);Ot([l()],gt.prototype,"visit",2);Ot([l()],gt.prototype,"shown",2);gt=Ot([$("hud-stage-settings")],gt);export{gt as HudStageSettings};
