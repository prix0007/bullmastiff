import{r as l,t as C,i as _,a as A,b as f,c as $,d as c,A as d,e as a,f as U,g as b,n as S,h as M,j as I,k as Y,l as q,m as W,o as K,s as L,p as R}from"./app.js";import{t as V,M as H}from"./mail-test.js";import"./hud-browser-permission.js";var J=Object.defineProperty,X=Object.getOwnPropertyDescriptor,k=(t,e,s,i)=>{for(var r=i>1?void 0:i?X(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(r=(i?n(e,s,r):n(r))||r);return i&&r&&J(e,s,r),r};function Q(t){return t instanceof b?t.status===413||t.code==="too_large"||t.code==="file_too_large"?"This backup is larger than 2 GB, so it can’t be restored here.":t.code==="not_new"?"Restore works only in a new data folder. Your data was not changed.":t.message:t instanceof Error?t.message:String(t)}async function Z(t){try{const e=await U("GET","/api/system",void 0,{signal:t}),i=(Array.isArray(e.checks)?e.checks:[]).find(r=>r.id==="data_dir")?.path??e.data_dir;return typeof i=="string"?i:""}catch{return""}}let y=class extends _{constructor(){super(...arguments),this.busy=!1,this.sending=!1,this.pct=0,this.status="",this.error="",this.folder="",this.ctrl=null,this.folderCtrl=null}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),A(this),this.folderCtrl=new AbortController,Z(this.folderCtrl.signal).then(t=>this.folder=t)}disconnectedCallback(){super.disconnectedCallback(),this.folderCtrl?.abort(),this.ctrl?.abort()}get restoring(){return this.busy}pick(){this.error="",this.querySelector("#setup-restore-file")?.click()}async restore(t){if(this.busy)return;const e=this.ctrl=new AbortController;this.busy=!0,this.sending=!0,this.error="",this.pct=0,this.status=`Restoring ${t.name}…`,this.dispatchEvent(new CustomEvent("hud-step-change",{bubbles:!0}));try{const s=await f.setup.restore(t,{signal:e.signal,onProgress:i=>this.pct=i,onUploaded:()=>{this.sending=!1,this.status="Checking the backup…"}});this.status="Restored.",$("Backup restored.",{from:"chrome"}),this.dispatchEvent(new CustomEvent("hud-restored",{detail:{result:s},bubbles:!0}))}catch(s){if(c(s)){this.status="Restore cancelled. Nothing was changed.";return}this.status="",this.error=Q(s),await this.updateComplete,this.querySelector('[data-testid="setup-restore"]')?.focus()}finally{this.busy=!1,this.sending=!1,this.ctrl=null;const s=this.querySelector("#setup-restore-file");s&&(s.value=""),this.dispatchEvent(new CustomEvent("hud-step-change",{bubbles:!0}))}}cancel(){this.ctrl?.abort()}render(){const t=`Your profile, resumes and applications are saved in your data folder${this.folder?` (${this.folder})`:""}. AI and Gmail are optional: when you turn one on, only what an action needs is sent to it. Setup takes about 3 minutes, and every step after About you can be skipped.`;return a`<div class="wiz-step" data-testid="setup-welcome">
      <p class="setup-tagline">Land the job, honestly.</p>
      <p class="setup-privacy" data-testid="setup-privacy">
        Everything stays on this computer. Nothing leaves it unless you connect AI or Gmail.<hud-info-tip in-modal label="About your data" text=${t}></hud-info-tip>
      </p>
      <div class="setup-actions">
        <button type="button" class="btn" data-testid="setup-restore" ?disabled=${this.busy} aria-describedby="setup-restore-help" @click=${()=>this.pick()}>
          <sl-icon name="upload" aria-hidden="true"></sl-icon>Restore a backup
        </button>
        <span class="field-help" id="setup-restore-help">A file made with Export my data.</span>
        <input
          id="setup-restore-file"
          data-testid="setup-restore-file"
          type="file"
          accept=".zip,application/zip"
          hidden
          aria-label="Backup zip"
          @change=${e=>{const s=e.target.files?.[0];s&&this.restore(s)}}
        />
        ${this.busy?a`<progress max="100" .value=${this.pct} aria-label="Backup upload" aria-valuenow=${this.pct}></progress>
              ${this.sending?a`<button type="button" class="btn ghost sm" data-testid="setup-restore-cancel" @click=${()=>this.cancel()}>Cancel</button>`:d}`:d}
      </div>
      <p class="setup-result" role="status" data-testid="setup-restore-status">${this.status}</p>
      <p class="field-error" role="alert" data-testid="setup-restore-error">${this.error}</p>
    </div>`}};k([l()],y.prototype,"busy",2);k([l()],y.prototype,"sending",2);k([l()],y.prototype,"pct",2);k([l()],y.prototype,"status",2);k([l()],y.prototype,"error",2);k([l()],y.prototype,"folder",2);y=k([C("onboarding-step-welcome")],y);var tt=Object.defineProperty,et=Object.getOwnPropertyDescriptor,P=(t,e,s,i)=>{for(var r=i>1?void 0:i?et(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(r=(i?n(e,s,r):n(r))||r);return i&&r&&tt(e,s,r),r};const st="Anthropic rejected this key. Check you copied all of it.",rt=["The assistant","Cover letter and email drafts","Polishing an email"];let v=class extends _{constructor(){super(...arguments),this.draft=M(),this.status=null,this.loading=!0,this.keyError="",this.formError="",this.ctrl=null}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),A(this),this.load()}disconnectedCallback(){super.disconnectedCallback(),this.ctrl?.abort()}async load(){const t=this.ctrl=new AbortController;this.loading=!0;try{this.status=await I.status({signal:t.signal})}catch(e){if(c(e))return;this.status=null}finally{this.ctrl===t&&(this.loading=!1)}if(!this.draft.choice){const e=this.status?.cli;this.draft.choice=this.status?.provider==="off"||!this.status?e?.found&&e.signed_in?"claude-code":"api":this.status.provider==="tutorial"?"api":this.status.provider}this.changed()}changed(){this.requestUpdate(),this.dispatchEvent(new CustomEvent("hud-step-change",{bubbles:!0}))}get keyStored(){return!!this.status?.key.stored}get primaryLabel(){switch(this.draft.choice){case"claude-code":return"Use Claude Code";case"off":return"Continue without AI";default:return this.draft.key.trim()||!this.keyStored?"Save and continue":"Continue"}}async focusKey(){await this.updateComplete,this.querySelector("#setup-ai-key")?.focus()}async submit(t){this.keyError="",this.formError="";const e=this.draft.choice??"api";try{if(e==="api"){const s=this.draft.key.trim();if(!s)return this.keyStored?(await I.setProvider("api",{signal:t}),!0):(this.keyError="Paste your API key, or choose No AI for now.",await this.focusKey(),!1);const i=await I.saveKey(s,{signal:t});return this.draft.key="",i.unchecked&&$("Key saved. It will be checked when you are back online.",{from:"chrome"}),!0}return await I.setProvider(e,{signal:t}),!0}catch(s){if(c(s))return!1;const i=Y(s),r=s instanceof Error?s.message:String(s);return e==="api"&&(i==="invalid_key"||i==="")?(this.keyError=i==="invalid_key"?st:r,await this.focusKey()):(this.formError=r,$(r,{from:"chrome"})),!1}finally{this.requestUpdate()}}choose(t){this.draft.choice=t,this.keyError="",this.formError="",this.changed()}option(t,e,s,i){return a`<label class="setup-option">
      <input type="radio" name="setup-ai" value=${t} data-testid=${i} .checked=${this.draft.choice===t} @change=${()=>this.choose(t)} @click=${()=>this.choose(t)} />
      <span>${e}<span class="sub">${s}</span></span>
    </label>`}keyField(){const t=["setup-ai-key-help",this.keyError?"setup-ai-key-error":""].filter(Boolean).join(" ");return a`<div class="field">
      <label class="field-label" for="setup-ai-key">API key</label>
      <div class="setup-actions">
        <input
          id="setup-ai-key"
          data-testid="setup-ai-key"
          class="field-input"
          type=${this.draft.show?"text":"password"}
          autocomplete="off"
          spellcheck="false"
          maxlength="400"
          .value=${this.draft.key}
          aria-invalid=${this.keyError?"true":"false"}
          aria-describedby=${t}
          @input=${e=>{this.draft.key=e.target.value,this.keyError&&(this.keyError=""),this.changed()}}
        />
        <button type="button" class="btn ghost sm" data-testid="setup-ai-show" aria-pressed=${this.draft.show?"true":"false"} @click=${()=>{this.draft.show=!this.draft.show,this.changed()}}>${this.draft.show?"Hide":"Show"}</button>
      </div>
      <p class="field-help" id="setup-ai-key-help">
        ${this.keyStored&&!this.draft.key?`A key ending ${this.status?.key.last4??""} is saved.`:"Kept in your system keychain."}<hud-info-tip
          in-modal
          label="About the API key"
          text="Create a key at console.anthropic.com under API keys, then paste it here. It is checked with Anthropic (no tokens are spent) and kept in your system keychain, never in the data folder. You pay Anthropic for what you use."
        ></hud-info-tip>
      </p>
      ${this.keyError?a`<p class="field-error" id="setup-ai-key-error" data-testid="setup-ai-key-error">${this.keyError}</p>`:d}
    </div>`}render(){if(this.loading)return a`<div class="wiz-step"><hud-state kind="loading" heading="Looking for Claude Code…"></hud-state></div>`;const t=this.status?.cli,e=t?.found?this.option("claude-code","Claude Code (your subscription)",t.signed_in?"Found and signed in.":"Found. Sign in to Claude Code first.","setup-ai-cli"):d,s=this.option("api","My Anthropic API key","Pay as you go.","setup-ai-api");return a`<div class="wiz-step" data-testid="setup-ai">
      <p class="wiz-hint">
        AI drafts letters and runs the assistant. Optional.<hud-info-tip
          in-modal
          label="About AI"
          text="Only what an action needs is sent to the AI you choose. Everything else stays on this computer. You can change this any time in Settings → Connections."
        ></hud-info-tip>
      </p>
      <fieldset class="setup-choice">
        <legend>How should Bullmastiff use AI?</legend>
        ${t?.found&&t.signed_in?a`${e}${s}`:a`${s}${e}`}
        ${this.option("off","No AI for now","You can turn it on later.","setup-ai-off")}
      </fieldset>
      ${this.draft.choice==="api"||this.draft.choice===null?this.keyField():d}
      ${this.draft.choice==="off"?a`<div data-testid="setup-ai-needs">
            <p class="wiz-hint">These need AI. Everything else works without it:</p>
            <ul class="setup-walk">
              ${rt.map(i=>a`<li>${i}</li>`)}
            </ul>
          </div>`:d}
      <p class="field-error" role="alert" data-testid="setup-ai-error">${this.formError}</p>
    </div>`}};P([S({attribute:!1})],v.prototype,"draft",2);P([l()],v.prototype,"status",2);P([l()],v.prototype,"loading",2);P([l()],v.prototype,"keyError",2);P([l()],v.prototype,"formError",2);v=P([C("onboarding-step-ai")],v);var it=Object.defineProperty,at=Object.getOwnPropertyDescriptor,g=(t,e,s,i)=>{for(var r=i>1?void 0:i?at(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(r=(i?n(e,s,r):n(r))||r);return i&&r&&it(e,s,r),r};const ot="https://myaccount.google.com/signinoptions/twosv",nt="https://myaccount.google.com/apppasswords",lt=/@(gmail|googlemail)\.com$/i,x={auth_failed:"Google rejected the password. Make a new app password and paste it.",two_step_off:"Turn on 2-Step Verification in your Google Account, then make an app password.",app_passwords_blocked:"This account can't use app passwords. Ask your Google Workspace admin, or use another Gmail.",imap_disabled:"IMAP is off for this Gmail. Turn it on in Gmail settings, then try again.",offline:"Can't reach Gmail. Check your internet connection, then try again.",timeout:"Gmail didn't answer in time. Try again.",unknown:"Couldn't sign in to Gmail. Try again, or make a new app password."};function j(t){return x[t??""]??x.unknown}let m=class extends _{constructor(){super(...arguments),this.draft=q(),this.aboutEmail="",this.aboutName="",this.result=null,this.testing=!1,this.step=null,this.errors={},this.ctrl=null}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),A(this),(!this.draft.email||this.draft.prefilled)&&lt.test(this.aboutEmail.trim())&&(this.draft.email=this.aboutEmail.trim(),this.draft.prefilled=!0),this.draft.from_name||(this.draft.from_name=this.aboutName.trim())}disconnectedCallback(){super.disconnectedCallback(),this.ctrl?.abort()}get primaryLabel(){return"Connect Gmail"}validate(){const t={};/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(this.draft.email.trim())||(t.email="Enter the Gmail address you send from."),this.draft.password.replace(/\s+/g,"")||(t.password="Paste the 16-character app password."),this.errors=t;const e=t.email?"setup-gmail-email":t.password?"setup-gmail-password":"";return e&&this.updateComplete.then(()=>this.querySelector(`#${e}`)?.focus()),!e}fail(t){const e=t instanceof b?t.code:"",s=t instanceof b&&(t.status===404||t.status===405)?"Test isn’t available in this version. Connect Gmail checks the password too.":j(e||(t instanceof b&&t.kind==="network"?"offline":"unknown"));this.show(!1,s,e)}show(t,e,s){this.result={ok:t,text:e,code:s},$(e,{from:"chrome"})}async test(){if(this.testing||!this.validate())return;this.ctrl?.abort();const t=this.ctrl=new AbortController;this.testing=!0,this.step=null,this.result=null;try{const e=await V({email:this.draft.email.trim(),app_password:this.draft.password},{signal:t.signal,onStep:s=>this.step=s});e.ok?this.show(!0,"Signed in. Gmail works.","ok"):this.show(!1,e.message||j(e.code),e.code??"unknown")}catch(e){c(e)||this.fail(e)}finally{this.ctrl===t&&(this.testing=!1,this.step=null)}}async submit(t){if(!this.validate())return!1;try{return await f.outreach.connectMail({email:this.draft.email.trim(),app_password:this.draft.password,from_name:this.draft.from_name.trim()||void 0},{signal:t}),this.draft.password="",!0}catch(e){return c(e)||this.fail(e),!1}}field(t,e,s,i,r,o,n=!1){return a`<div class="field">
      <label class="field-label" for=${t}>${e}${n?a` <span class="opt">(optional)</span>`:d}</label>
      <input
        id=${t}
        data-testid=${t}
        class="field-input"
        type=${i}
        autocomplete=${r}
        spellcheck="false"
        .value=${this.draft[s]}
        aria-invalid=${o?"true":"false"}
        aria-describedby=${o?`${t}-error`:d}
        @input=${u=>{this.draft[s]=u.target.value,s==="email"&&(this.draft.prefilled=!1),o&&(this.errors={})}}
      />
      ${o?a`<p class="field-error" id="${t}-error">${o}</p>`:d}
    </div>`}render(){const t=this.result;return a`<div class="wiz-step" data-testid="setup-gmail">
      <p class="wiz-hint">
        Send follow-ups and see replies from your Gmail.<hud-info-tip
          in-modal
          label="About Gmail"
          text="Bullmastiff signs in with an app password, a separate password Google makes for one app. It needs 2-Step Verification on. Work and school (Workspace) accounts may have app passwords turned off by their admin. The password is kept in your system keychain."
        ></hud-info-tip>
      </p>
      <ol class="setup-walk" data-testid="setup-gmail-walkthrough">
        <li id="setup-gmail-2sv">Turn on 2-Step Verification: <a href=${ot} target="_blank" rel="noopener noreferrer">Google security (opens in your browser)</a></li>
        <li>Create an app password: <a href=${nt} target="_blank" rel="noopener noreferrer">App passwords (opens in your browser)</a></li>
        <li>Paste it below.</li>
      </ol>
      <div class="wiz-fields">
        ${this.field("setup-gmail-email","Gmail address","email","email","email",this.errors.email)}
        ${this.field("setup-gmail-name","Name on your emails","from_name","text","name",void 0,!0)}
        ${this.field("setup-gmail-password","App password","password","password","off",this.errors.password)}
      </div>
      <div class="setup-actions">
        <button type="button" class="btn" data-testid="setup-gmail-test" aria-busy=${this.testing?"true":"false"} ?disabled=${this.testing} @click=${()=>{this.test()}}>
          ${this.testing?a`<span class="spin" aria-hidden="true"></span>${this.step?H[this.step]:"Testing…"}`:"Test connection"}
        </button>
      </div>
      <p class="setup-result ${t?t.ok?"ok":"bad":""}" role="status" data-testid="setup-gmail-result">
        ${t?a`<sl-icon name=${t.ok?"check2-circle":"exclamation-circle"} aria-hidden="true"></sl-icon><span>${t.text}${t.code==="two_step_off"?a` <a href="#setup-gmail-2sv">See step 1</a>`:d}</span>`:d}
      </p>
    </div>`}};g([S({attribute:!1})],m.prototype,"draft",2);g([S({attribute:!1})],m.prototype,"aboutEmail",2);g([S({attribute:!1})],m.prototype,"aboutName",2);g([l()],m.prototype,"result",2);g([l()],m.prototype,"testing",2);g([l()],m.prototype,"step",2);g([l()],m.prototype,"errors",2);m=g([C("onboarding-step-gmail")],m);var dt=Object.defineProperty,ht=Object.getOwnPropertyDescriptor,p=(t,e,s,i)=>{for(var r=i>1?void 0:i?ht(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(r=(i?n(e,s,r):n(r))||r);return i&&r&&dt(e,s,r),r};const pt=`No supported browser found. Install ${L()}, then Check again.`,D="Auto-apply is turned off on this computer. Everything else works without it.";let h=class extends _{constructor(){super(...arguments),this.draft=W(),this.doc=null,this.unavailable="",this.loading=!0,this.testing=!1,this.result="",this.testFailed=!1,this.formError="",this.custom="",this.customError="",this.ctrl=null}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),A(this),this.load()}disconnectedCallback(){super.disconnectedCallback(),this.ctrl?.abort()}get options(){const t=this.doc;if(!t)return[];const e=Array.isArray(t.found)?t.found:[],s=t.selected;return s&&!e.some(i=>i.path===s.path)?[s,...e]:e}take(t){this.doc=t,t.selected?.name&&K.set({name:t.selected.name});const e=this.options;(t.overridden||!this.draft.selected||!e.some(s=>s.path===this.draft.selected))&&(this.draft.selected=t.selected?.path??e[0]?.path??null)}async load(t=!1){this.ctrl?.abort();const e=this.ctrl=new AbortController;this.loading=!0,this.unavailable="";try{this.take(await f.apply.browser({refresh:t},{signal:e.signal}))}catch(s){if(c(s))return;this.doc=null;try{const i=await f.setup.status({signal:e.signal});this.unavailable=i.browser.name?`Auto-apply uses ${i.browser.name}.`:D}catch{this.unavailable=s instanceof b&&s.status===404?D:"Auto-apply uses the browser it found on this computer."}}finally{this.ctrl===e&&(this.loading=!1),this.dispatchEvent(new CustomEvent("hud-step-change",{bubbles:!0}))}}get chosen(){return this.options.find(t=>t.path===this.draft.selected)??null}get changed(){const t=this.chosen;return!!t&&!this.doc?.overridden&&t.path!==this.doc?.selected?.path}get primaryLabel(){const t=this.chosen;return t?`Use ${t.name}`:"Continue"}async save(t,e){this.take(await f.apply.chooseBrowser(t.path,{signal:e}))}async submit(t){const e=this.chosen;if(!e||!this.changed)return!0;this.formError="";try{return await this.save(e,t),!0}catch(s){return c(s)?!1:s instanceof b&&(s.status===404||s.status===405)?!0:(this.formError=s instanceof Error?s.message:String(s),$(this.formError,{from:"chrome"}),!1)}}async test(){const t=this.chosen;if(!t||this.testing)return;this.testing=!0,this.testFailed=!1,this.result="";const e=this.ctrl?.signal;try{this.changed&&await this.save(t,e),await f.apply.testBrowser({signal:e}),this.result=`${t.name} opened and closed. It works.`}catch(s){if(c(s))return;this.testFailed=!(s instanceof b&&s.status===404),this.result=s instanceof b&&s.status===404?"Test isn’t available in this version.":`${t.name} didn’t open: ${s instanceof Error?s.message:String(s)}`}finally{this.testing=!1}}async useCustom(){const t=this.custom.trim();if(this.customError="",!t.startsWith("/")){this.customError="Enter the full path of the browser program, like /Applications/Example.app/Contents/MacOS/Example.";return}try{this.take(await f.apply.chooseBrowser(t,{signal:this.ctrl?.signal})),this.draft.selected=this.doc?.selected?.path??this.draft.selected,this.custom="",this.dispatchEvent(new CustomEvent("hud-step-change",{bubbles:!0}))}catch(e){if(c(e))return;this.customError=e instanceof b&&e.status===404?"Choosing another browser isn’t available in this version.":e instanceof Error?e.message:String(e)}}chooseAnother(){return a`<details class="setup-folder" data-testid="setup-browser-other">
      <summary>Choose another…</summary>
      <div class="row">
        <div class="field">
          <label class="field-label" for="setup-browser-path">Program path</label>
          <input
            id="setup-browser-path"
            class="field-input"
            data-testid="setup-browser-path"
            spellcheck="false"
            .value=${this.custom}
            aria-invalid=${this.customError?"true":"false"}
            aria-describedby=${this.customError?"setup-browser-path-error":d}
            @input=${t=>this.custom=t.target.value}
            @keydown=${t=>{t.key==="Enter"&&(t.preventDefault(),this.useCustom())}}
          />
        </div>
        <button type="button" class="btn" data-testid="setup-browser-path-use" @click=${()=>{this.useCustom()}}>Use this browser</button>
      </div>
      ${this.customError?a`<p class="field-error" id="setup-browser-path-error">${this.customError}</p>`:d}
    </details>`}render(){if(this.loading)return a`<div class="wiz-step"><hud-state kind="loading" heading="Looking for browsers…"></hud-state></div>`;const t=a`<p class="wiz-hint">
      Auto-apply fills forms in its own browser window. Optional.<hud-info-tip
        in-modal
        label="About the auto-apply browser"
        text=${`Auto-apply opens a separate window with its own profile, so your everyday browsing is untouched. ${L()} work. You review every form before anything is sent.`}
      ></hud-info-tip>
    </p>`,e=this.doc,s=this.options;let i;return e?e.overridden?i=a`<p data-testid="setup-browser-current">Auto-apply uses ${e.selected?.name??"the browser"} (set by RESUME_APPLY_BROWSER).</p>`:s.length?i=a`<fieldset class="setup-choice">
          <legend>Browser for auto-apply</legend>
          ${s.map(r=>a`<label class="setup-option">
              <input
                type="radio"
                name="setup-browser"
                value=${r.path}
                data-testid="setup-browser-${r.id}"
                .checked=${this.draft.selected===r.path}
                @change=${()=>{this.draft.selected=r.path,this.result="",this.requestUpdate(),this.dispatchEvent(new CustomEvent("hud-step-change",{bubbles:!0}))}}
              />
              <span>${r.name}${r.version?a`<span class="sub">Version ${r.version}</span>`:d}</span>
            </label>`)}
        </fieldset>
        <div class="setup-actions">
          <button type="button" class="btn" data-testid="setup-browser-test" aria-busy=${this.testing?"true":"false"} ?disabled=${this.testing} @click=${()=>{this.test()}}>
            ${this.testing?a`<span class="spin" aria-hidden="true"></span>Opening…`:"Test: open a window"}
          </button>
        </div>
        ${this.chooseAnother()}`:i=a`<p data-testid="setup-browser-none">${pt}</p>
        <p class="wiz-hint">Everything else works without it.</p>
        <button type="button" class="btn" data-testid="setup-browser-recheck" @click=${()=>{this.load(!0)}}>Check again</button>
        ${this.chooseAnother()}`:i=a`<p data-testid="setup-browser-current">${this.unavailable}</p>`,a`<div class="wiz-step" data-testid="setup-browser">
      ${t} ${i}
      <p class="setup-result" role="status" data-testid="setup-browser-result">${this.result}</p>
      ${e&&s.length?a`<hud-browser-permission ?open=${this.testFailed}></hud-browser-permission>`:d}
      <p class="field-error" role="alert" data-testid="setup-browser-error">${this.formError}</p>
    </div>`}};p([S({attribute:!1})],h.prototype,"draft",2);p([l()],h.prototype,"doc",2);p([l()],h.prototype,"unavailable",2);p([l()],h.prototype,"loading",2);p([l()],h.prototype,"testing",2);p([l()],h.prototype,"result",2);p([l()],h.prototype,"testFailed",2);p([l()],h.prototype,"formError",2);p([l()],h.prototype,"custom",2);p([l()],h.prototype,"customError",2);h=p([C("onboarding-step-browser")],h);var ut=Object.defineProperty,ct=Object.getOwnPropertyDescriptor,G=(t,e,s,i)=>{for(var r=i>1?void 0:i?ct(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(r=(i?n(e,s,r):n(r))||r);return i&&r&&ut(e,s,r),r};const ft=1e3;let O=class extends _{constructor(){super(...arguments),this.skipped=[],this.status=null,this.loadError="",this.ctrl=null,this.timer=null}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),A(this),this.load()}disconnectedCallback(){super.disconnectedCallback(),this.ctrl?.abort(),this.timer&&clearTimeout(this.timer)}get primaryId(){return this.status?R(this.status).id:"jobs"}get primaryLabel(){return this.status?R(this.status).label:"Find jobs"}async load(){this.ctrl?.abort();const t=this.ctrl=new AbortController;this.loadError="";try{const e=await f.setup.status({signal:t.signal});if(this.ctrl!==t)return;this.status=e,this.dispatchEvent(new CustomEvent("hud-step-change",{bubbles:!0})),this.timer&&clearTimeout(this.timer),e.tools.latex.state==="downloading"&&(this.timer=setTimeout(()=>{this.load()},ft))}catch(e){if(c(e)||this.ctrl!==t)return;this.loadError=e instanceof Error?e.message:String(e)}}finish(t){this.dispatchEvent(new CustomEvent("hud-ready-finish",{detail:{next:t},bubbles:!0}))}onAction(t){if(t.target==="profile")return this.finish("profile");if(t.id==="latex"){f.setup.warmup().catch(()=>{}),this.load();return}t.target&&this.dispatchEvent(new CustomEvent("hud-step-goto",{detail:{step:t.target},bubbles:!0}))}render(){let t;this.loadError?t=a`<hud-error variant="block" data-testid="setup-ready-error" heading="Couldn't read the setup status" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`:this.status?t=a`<h3 class="wiz-section-title" id="setup-ready-h">Your setup</h3>
        <hud-setup-checklist labelled-by="setup-ready-h" .status=${this.status} .skipped=${this.skipped} @hud-setup-action=${s=>this.onAction(s.detail.row)}></hud-setup-checklist>`:t=a`<hud-state kind="loading" heading="Checking your setup…"></hud-state>`;const e=this.status?.profile.empty??!1;return a`<div class="wiz-step" data-testid="setup-ready">
      <p class="wiz-hint">
        You're set. Anything skipped can be set up later.<hud-info-tip
          in-modal
          label="About this step"
          text="Anything you skipped stays here, and in Settings → Account → Setup, with a Set up button. The PDF engine downloads in the background the first time; nothing waits for it."
        ></hud-info-tip>
      </p>
      ${t}
      <div class="setup-more">
        ${e?a`<button type="button" class="btn" data-testid="setup-ready-jobs" @click=${()=>this.finish("jobs")}>Find jobs</button>`:d}
        <button type="button" class="btn ghost" data-testid="setup-ready-tour" @click=${()=>this.finish("tour")}>Take the 1-minute tour</button>
      </div>
    </div>`}};G([S({attribute:!1})],O.prototype,"skipped",2);G([l()],O.prototype,"status",2);G([l()],O.prototype,"loadError",2);O=G([C("onboarding-step-ready")],O);var bt=Object.defineProperty,mt=Object.getOwnPropertyDescriptor,T=(t,e,s,i)=>{for(var r=i>1?void 0:i?mt(e,s):e,o=t.length-1,n;o>=0;o--)(n=t[o])&&(r=(i?n(e,s,r):n(r))||r);return i&&r&&bt(e,s,r),r};function yt(t){const e=[],s=t.replace(/\r\n/g,`
`).split(`

`),i=s.pop()??"";for(const r of s){let o="message";const n=[];for(const u of r.split(`
`))u.startsWith("event:")?o=u.slice(6).trim():u.startsWith("data:")&&n.push(u.slice(5).trimStart());try{e.push({event:o,data:n.length?JSON.parse(n.join(`
`)):{}})}catch{e.push({event:o,data:{message:n.join(`
`)}})}}return{events:e,rest:i}}const gt={check:"Checking the folder…",database:"Copying the database…",verify:"Checking the copy…",files:"Copying your files…",browser:"Copying the browser profile…",marker:"Finishing the copy…",schema:"Updating the data…",restore:"Restoring your data…",done:"Almost done…"};let E=class extends _{constructor(){super(...arguments),this.path="",this.busy=!1,this.progress="",this.error="",this.ctrl=null}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),A(this)}disconnectedCallback(){super.disconnectedCallback(),this.ctrl?.abort()}get running(){return this.busy}cancel(){this.ctrl?.abort()}async run(){if(this.busy)return;const t=this.path.trim();if(this.error="",!t.startsWith("/")){this.error="Enter the folder’s full path, like /Users/you/Bullmastiff.",await this.updateComplete,this.querySelector("#setup-folder-path")?.focus();return}const e=this.ctrl=new AbortController;this.busy=!0,this.progress="Checking the folder…";let s=null,i="";try{const r=await fetch("/api/import/folder",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",body:JSON.stringify({from:t}),signal:e.signal});if(!r.ok||!r.body)i=(await r.json().catch(()=>({}))).error||`The import failed (HTTP ${r.status}).`;else{const o=r.body.getReader(),n=new TextDecoder;let u="";for(;;){const{value:B,done:F}=await o.read();if(F)break;u+=n.decode(B,{stream:!0});const{events:z,rest:N}=yt(u);u=N;for(const w of z)w.event==="progress"?this.progress=gt[String(w.data.step)]??String(w.data.message??""):w.event==="done"?s=w.data:w.event==="error"&&(i=String(w.data.message??"The import failed."))}}}catch(r){if(e.signal.aborted){this.progress="Import cancelled. Nothing was changed.",this.busy=!1;return}i=r instanceof Error?r.message:String(r)}if(this.busy=!1,s&&!i){this.progress="Imported.",$("Folder imported.",{from:"chrome"}),this.dispatchEvent(new CustomEvent("hud-folder-imported",{detail:{result:s},bubbles:!0}));return}this.progress="",this.error=i||"The import stopped before it finished. Nothing was changed."}render(){return a`<details class="setup-folder" data-testid="setup-folder">
      <summary>Import from an existing Bullmastiff folder</summary>
      <p class="wiz-hint">
        Brings in its profile, resumes and applications. The folder isn’t changed.<hud-info-tip
          in-modal
          label="About folder import"
          text="Use this to move from another copy of Bullmastiff (a checkout or a data folder). Stop that copy first. Everything is copied into this new data folder; the old folder is only read."
        ></hud-info-tip>
      </p>
      <div class="row">
        <div class="field">
          <label class="field-label" for="setup-folder-path">Folder</label>
          <input
            id="setup-folder-path"
            class="field-input"
            data-testid="setup-folder-path"
            spellcheck="false"
            autocomplete="off"
            .value=${this.path}
            ?disabled=${this.busy}
            aria-invalid=${this.error?"true":"false"}
            aria-describedby=${this.error?"setup-folder-error":d}
            @input=${t=>this.path=t.target.value}
            @keydown=${t=>{t.key==="Enter"&&(t.preventDefault(),this.run())}}
          />
        </div>
        <button type="button" class="btn" data-testid="setup-folder-import" aria-busy=${this.busy?"true":"false"} ?disabled=${this.busy} @click=${()=>{this.run()}}>
          ${this.busy?a`<span class="spin" aria-hidden="true"></span>Importing…`:"Import folder"}
        </button>
        ${this.busy?a`<button type="button" class="btn ghost sm" data-testid="setup-folder-cancel" @click=${()=>this.cancel()}>Cancel</button>`:d}
      </div>
      <p class="setup-result" role="status" data-testid="setup-folder-progress">${this.progress}</p>
      <p class="field-error" role="alert" id="setup-folder-error" data-testid="setup-folder-error">${this.error}</p>
    </details>`}};T([l()],E.prototype,"path",2);T([l()],E.prototype,"busy",2);T([l()],E.prototype,"progress",2);T([l()],E.prototype,"error",2);E=T([C("onboarding-folder-import")],E);
