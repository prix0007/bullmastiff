import{q as k,u as z,v as S,S as I,_ as i,w as V,r as C,n as s,x as T,y as _,z as E,F as R,H as F,L as A,B as x,C as p,D as B,e as n,i as D,E as c,c as P,T as g,P as y,G as O,I as L,A as m,J as w,K as U,M as N,N as q,O as H,Q as j,t as K}from"./app.js";var M=k`
  :host {
    display: block;
  }

  .input {
    flex: 1 1 auto;
    display: inline-flex;
    align-items: stretch;
    justify-content: start;
    position: relative;
    width: 100%;
    font-family: var(--sl-input-font-family);
    font-weight: var(--sl-input-font-weight);
    letter-spacing: var(--sl-input-letter-spacing);
    vertical-align: middle;
    overflow: hidden;
    cursor: text;
    transition:
      var(--sl-transition-fast) color,
      var(--sl-transition-fast) border,
      var(--sl-transition-fast) box-shadow,
      var(--sl-transition-fast) background-color;
  }

  /* Standard inputs */
  .input--standard {
    background-color: var(--sl-input-background-color);
    border: solid var(--sl-input-border-width) var(--sl-input-border-color);
  }

  .input--standard:hover:not(.input--disabled) {
    background-color: var(--sl-input-background-color-hover);
    border-color: var(--sl-input-border-color-hover);
  }

  .input--standard.input--focused:not(.input--disabled) {
    background-color: var(--sl-input-background-color-focus);
    border-color: var(--sl-input-border-color-focus);
    box-shadow: 0 0 0 var(--sl-focus-ring-width) var(--sl-input-focus-ring-color);
  }

  .input--standard.input--focused:not(.input--disabled) .input__control {
    color: var(--sl-input-color-focus);
  }

  .input--standard.input--disabled {
    background-color: var(--sl-input-background-color-disabled);
    border-color: var(--sl-input-border-color-disabled);
    opacity: 0.5;
    cursor: not-allowed;
  }

  .input--standard.input--disabled .input__control {
    color: var(--sl-input-color-disabled);
  }

  .input--standard.input--disabled .input__control::placeholder {
    color: var(--sl-input-placeholder-color-disabled);
  }

  /* Filled inputs */
  .input--filled {
    border: none;
    background-color: var(--sl-input-filled-background-color);
    color: var(--sl-input-color);
  }

  .input--filled:hover:not(.input--disabled) {
    background-color: var(--sl-input-filled-background-color-hover);
  }

  .input--filled.input--focused:not(.input--disabled) {
    background-color: var(--sl-input-filled-background-color-focus);
    outline: var(--sl-focus-ring);
    outline-offset: var(--sl-focus-ring-offset);
  }

  .input--filled.input--disabled {
    background-color: var(--sl-input-filled-background-color-disabled);
    opacity: 0.5;
    cursor: not-allowed;
  }

  .input__control {
    flex: 1 1 auto;
    font-family: inherit;
    font-size: inherit;
    font-weight: inherit;
    min-width: 0;
    height: 100%;
    color: var(--sl-input-color);
    border: none;
    background: inherit;
    box-shadow: none;
    padding: 0;
    margin: 0;
    cursor: inherit;
    -webkit-appearance: none;
  }

  .input__control::-webkit-search-decoration,
  .input__control::-webkit-search-cancel-button,
  .input__control::-webkit-search-results-button,
  .input__control::-webkit-search-results-decoration {
    -webkit-appearance: none;
  }

  .input__control:-webkit-autofill,
  .input__control:-webkit-autofill:hover,
  .input__control:-webkit-autofill:focus,
  .input__control:-webkit-autofill:active {
    box-shadow: 0 0 0 var(--sl-input-height-large) var(--sl-input-background-color-hover) inset !important;
    -webkit-text-fill-color: var(--sl-color-primary-500);
    caret-color: var(--sl-input-color);
  }

  .input--filled .input__control:-webkit-autofill,
  .input--filled .input__control:-webkit-autofill:hover,
  .input--filled .input__control:-webkit-autofill:focus,
  .input--filled .input__control:-webkit-autofill:active {
    box-shadow: 0 0 0 var(--sl-input-height-large) var(--sl-input-filled-background-color) inset !important;
  }

  .input__control::placeholder {
    color: var(--sl-input-placeholder-color);
    user-select: none;
    -webkit-user-select: none;
  }

  .input:hover:not(.input--disabled) .input__control {
    color: var(--sl-input-color-hover);
  }

  .input__control:focus {
    outline: none;
  }

  .input__prefix,
  .input__suffix {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    cursor: default;
  }

  .input__prefix ::slotted(sl-icon),
  .input__suffix ::slotted(sl-icon) {
    color: var(--sl-input-icon-color);
  }

  /*
   * Size modifiers
   */

  .input--small {
    border-radius: var(--sl-input-border-radius-small);
    font-size: var(--sl-input-font-size-small);
    height: var(--sl-input-height-small);
  }

  .input--small .input__control {
    height: calc(var(--sl-input-height-small) - var(--sl-input-border-width) * 2);
    padding: 0 var(--sl-input-spacing-small);
  }

  .input--small .input__clear,
  .input--small .input__password-toggle {
    width: calc(1em + var(--sl-input-spacing-small) * 2);
  }

  .input--small .input__prefix ::slotted(*) {
    margin-inline-start: var(--sl-input-spacing-small);
  }

  .input--small .input__suffix ::slotted(*) {
    margin-inline-end: var(--sl-input-spacing-small);
  }

  .input--medium {
    border-radius: var(--sl-input-border-radius-medium);
    font-size: var(--sl-input-font-size-medium);
    height: var(--sl-input-height-medium);
  }

  .input--medium .input__control {
    height: calc(var(--sl-input-height-medium) - var(--sl-input-border-width) * 2);
    padding: 0 var(--sl-input-spacing-medium);
  }

  .input--medium .input__clear,
  .input--medium .input__password-toggle {
    width: calc(1em + var(--sl-input-spacing-medium) * 2);
  }

  .input--medium .input__prefix ::slotted(*) {
    margin-inline-start: var(--sl-input-spacing-medium);
  }

  .input--medium .input__suffix ::slotted(*) {
    margin-inline-end: var(--sl-input-spacing-medium);
  }

  .input--large {
    border-radius: var(--sl-input-border-radius-large);
    font-size: var(--sl-input-font-size-large);
    height: var(--sl-input-height-large);
  }

  .input--large .input__control {
    height: calc(var(--sl-input-height-large) - var(--sl-input-border-width) * 2);
    padding: 0 var(--sl-input-spacing-large);
  }

  .input--large .input__clear,
  .input--large .input__password-toggle {
    width: calc(1em + var(--sl-input-spacing-large) * 2);
  }

  .input--large .input__prefix ::slotted(*) {
    margin-inline-start: var(--sl-input-spacing-large);
  }

  .input--large .input__suffix ::slotted(*) {
    margin-inline-end: var(--sl-input-spacing-large);
  }

  /*
   * Pill modifier
   */

  .input--pill.input--small {
    border-radius: var(--sl-input-height-small);
  }

  .input--pill.input--medium {
    border-radius: var(--sl-input-height-medium);
  }

  .input--pill.input--large {
    border-radius: var(--sl-input-height-large);
  }

  /*
   * Clearable + Password Toggle
   */

  .input__clear,
  .input__password-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: inherit;
    color: var(--sl-input-icon-color);
    border: none;
    background: none;
    padding: 0;
    transition: var(--sl-transition-fast) color;
    cursor: pointer;
  }

  .input__clear:hover,
  .input__password-toggle:hover {
    color: var(--sl-input-icon-color-hover);
  }

  .input__clear:focus,
  .input__password-toggle:focus {
    outline: none;
  }

  /* Don't show the browser's password toggle in Edge */
  ::-ms-reveal {
    display: none;
  }

  /* Hide the built-in number spinner */
  .input--no-spin-buttons input[type='number']::-webkit-outer-spin-button,
  .input--no-spin-buttons input[type='number']::-webkit-inner-spin-button {
    -webkit-appearance: none;
    display: none;
  }

  .input--no-spin-buttons input[type='number'] {
    -moz-appearance: textfield;
  }
`,e=class extends E{constructor(){super(...arguments),this.formControlController=new R(this,{assumeInteractionOn:["sl-blur","sl-input"]}),this.hasSlotController=new F(this,"help-text","label"),this.localize=new A(this),this.hasFocus=!1,this.title="",this.__numberInput=Object.assign(document.createElement("input"),{type:"number"}),this.__dateInput=Object.assign(document.createElement("input"),{type:"date"}),this.type="text",this.name="",this.value="",this.defaultValue="",this.size="medium",this.filled=!1,this.pill=!1,this.label="",this.helpText="",this.clearable=!1,this.disabled=!1,this.placeholder="",this.readonly=!1,this.passwordToggle=!1,this.passwordVisible=!1,this.noSpinButtons=!1,this.form="",this.required=!1,this.spellcheck=!0}get valueAsDate(){var t;return this.__dateInput.type=this.type,this.__dateInput.value=this.value,((t=this.input)==null?void 0:t.valueAsDate)||this.__dateInput.valueAsDate}set valueAsDate(t){this.__dateInput.type=this.type,this.__dateInput.valueAsDate=t,this.value=this.__dateInput.value}get valueAsNumber(){var t;return this.__numberInput.value=this.value,((t=this.input)==null?void 0:t.valueAsNumber)||this.__numberInput.valueAsNumber}set valueAsNumber(t){this.__numberInput.valueAsNumber=t,this.value=this.__numberInput.value}get validity(){return this.input.validity}get validationMessage(){return this.input.validationMessage}firstUpdated(){this.formControlController.updateValidity()}handleBlur(){this.hasFocus=!1,this.emit("sl-blur")}handleChange(){this.value=this.input.value,this.emit("sl-change")}handleClearClick(t){t.preventDefault(),this.value!==""&&(this.value="",this.emit("sl-clear"),this.emit("sl-input"),this.emit("sl-change")),this.input.focus()}handleFocus(){this.hasFocus=!0,this.emit("sl-focus")}handleInput(){this.value=this.input.value,this.formControlController.updateValidity(),this.emit("sl-input")}handleInvalid(t){this.formControlController.setValidity(!1),this.formControlController.emitInvalidEvent(t)}handleKeyDown(t){const o=t.metaKey||t.ctrlKey||t.shiftKey||t.altKey;t.key==="Enter"&&!o&&setTimeout(()=>{!t.defaultPrevented&&!t.isComposing&&this.formControlController.submit()})}handlePasswordToggle(){this.passwordVisible=!this.passwordVisible}handleDisabledChange(){this.formControlController.setValidity(this.disabled)}handleStepChange(){this.input.step=String(this.step),this.formControlController.updateValidity()}async handleValueChange(){await this.updateComplete,this.formControlController.updateValidity()}focus(t){this.input.focus(t)}blur(){this.input.blur()}select(){this.input.select()}setSelectionRange(t,o,r="none"){this.input.setSelectionRange(t,o,r)}setRangeText(t,o,r,u="preserve"){const l=o??this.input.selectionStart,d=r??this.input.selectionEnd;this.input.setRangeText(t,l,d,u),this.value!==this.input.value&&(this.value=this.input.value)}showPicker(){"showPicker"in HTMLInputElement.prototype&&this.input.showPicker()}stepUp(){this.input.stepUp(),this.value!==this.input.value&&(this.value=this.input.value)}stepDown(){this.input.stepDown(),this.value!==this.input.value&&(this.value=this.input.value)}checkValidity(){return this.input.checkValidity()}getForm(){return this.formControlController.getForm()}reportValidity(){return this.input.reportValidity()}setCustomValidity(t){this.input.setCustomValidity(t),this.formControlController.updateValidity()}render(){const t=this.hasSlotController.test("label"),o=this.hasSlotController.test("help-text"),r=this.label?!0:!!t,u=this.helpText?!0:!!o,d=this.clearable&&!this.disabled&&!this.readonly&&(typeof this.value=="number"||this.value.length>0);return n`
      <div
        part="form-control"
        class=${x({"form-control":!0,"form-control--small":this.size==="small","form-control--medium":this.size==="medium","form-control--large":this.size==="large","form-control--has-label":r,"form-control--has-help-text":u})}
      >
        <label
          part="form-control-label"
          class="form-control__label"
          for="input"
          aria-hidden=${r?"false":"true"}
        >
          <slot name="label">${this.label}</slot>
        </label>

        <div part="form-control-input" class="form-control-input">
          <div
            part="base"
            class=${x({input:!0,"input--small":this.size==="small","input--medium":this.size==="medium","input--large":this.size==="large","input--pill":this.pill,"input--standard":!this.filled,"input--filled":this.filled,"input--disabled":this.disabled,"input--focused":this.hasFocus,"input--empty":!this.value,"input--no-spin-buttons":this.noSpinButtons})}
          >
            <span part="prefix" class="input__prefix">
              <slot name="prefix"></slot>
            </span>

            <input
              part="input"
              id="input"
              class="input__control"
              type=${this.type==="password"&&this.passwordVisible?"text":this.type}
              title=${this.title}
              name=${p(this.name)}
              ?disabled=${this.disabled}
              ?readonly=${this.readonly}
              ?required=${this.required}
              placeholder=${p(this.placeholder)}
              minlength=${p(this.minlength)}
              maxlength=${p(this.maxlength)}
              min=${p(this.min)}
              max=${p(this.max)}
              step=${p(this.step)}
              .value=${B(this.value)}
              autocapitalize=${p(this.autocapitalize)}
              autocomplete=${p(this.autocomplete)}
              autocorrect=${p(this.autocorrect)}
              ?autofocus=${this.autofocus}
              spellcheck=${this.spellcheck}
              pattern=${p(this.pattern)}
              enterkeyhint=${p(this.enterkeyhint)}
              inputmode=${p(this.inputmode)}
              aria-describedby="help-text"
              @change=${this.handleChange}
              @input=${this.handleInput}
              @invalid=${this.handleInvalid}
              @keydown=${this.handleKeyDown}
              @focus=${this.handleFocus}
              @blur=${this.handleBlur}
            />

            ${d?n`
                  <button
                    part="clear-button"
                    class="input__clear"
                    type="button"
                    aria-label=${this.localize.term("clearEntry")}
                    @click=${this.handleClearClick}
                    tabindex="-1"
                  >
                    <slot name="clear-icon">
                      <sl-icon name="x-circle-fill" library="system"></sl-icon>
                    </slot>
                  </button>
                `:""}
            ${this.passwordToggle&&!this.disabled?n`
                  <button
                    part="password-toggle-button"
                    class="input__password-toggle"
                    type="button"
                    aria-label=${this.localize.term(this.passwordVisible?"hidePassword":"showPassword")}
                    @click=${this.handlePasswordToggle}
                    tabindex="-1"
                  >
                    ${this.passwordVisible?n`
                          <slot name="show-password-icon">
                            <sl-icon name="eye-slash" library="system"></sl-icon>
                          </slot>
                        `:n`
                          <slot name="hide-password-icon">
                            <sl-icon name="eye" library="system"></sl-icon>
                          </slot>
                        `}
                  </button>
                `:""}

            <span part="suffix" class="input__suffix">
              <slot name="suffix"></slot>
            </span>
          </div>
        </div>

        <div
          part="form-control-help-text"
          id="help-text"
          class="form-control__help-text"
          aria-hidden=${u?"false":"true"}
        >
          <slot name="help-text">${this.helpText}</slot>
        </div>
      </div>
    `}};e.styles=[z,S,M];e.dependencies={"sl-icon":I};i([V(".input__control")],e.prototype,"input",2);i([C()],e.prototype,"hasFocus",2);i([s()],e.prototype,"title",2);i([s({reflect:!0})],e.prototype,"type",2);i([s()],e.prototype,"name",2);i([s()],e.prototype,"value",2);i([T()],e.prototype,"defaultValue",2);i([s({reflect:!0})],e.prototype,"size",2);i([s({type:Boolean,reflect:!0})],e.prototype,"filled",2);i([s({type:Boolean,reflect:!0})],e.prototype,"pill",2);i([s()],e.prototype,"label",2);i([s({attribute:"help-text"})],e.prototype,"helpText",2);i([s({type:Boolean})],e.prototype,"clearable",2);i([s({type:Boolean,reflect:!0})],e.prototype,"disabled",2);i([s()],e.prototype,"placeholder",2);i([s({type:Boolean,reflect:!0})],e.prototype,"readonly",2);i([s({attribute:"password-toggle",type:Boolean})],e.prototype,"passwordToggle",2);i([s({attribute:"password-visible",type:Boolean})],e.prototype,"passwordVisible",2);i([s({attribute:"no-spin-buttons",type:Boolean})],e.prototype,"noSpinButtons",2);i([s({reflect:!0})],e.prototype,"form",2);i([s({type:Boolean,reflect:!0})],e.prototype,"required",2);i([s()],e.prototype,"pattern",2);i([s({type:Number})],e.prototype,"minlength",2);i([s({type:Number})],e.prototype,"maxlength",2);i([s()],e.prototype,"min",2);i([s()],e.prototype,"max",2);i([s()],e.prototype,"step",2);i([s()],e.prototype,"autocapitalize",2);i([s()],e.prototype,"autocorrect",2);i([s()],e.prototype,"autocomplete",2);i([s({type:Boolean})],e.prototype,"autofocus",2);i([s()],e.prototype,"enterkeyhint",2);i([s({type:Boolean,converter:{fromAttribute:t=>!(!t||t==="false"),toAttribute:t=>t?"true":"false"}})],e.prototype,"spellcheck",2);i([s()],e.prototype,"inputmode",2);i([_("disabled",{waitUntilFirstUpdate:!0})],e.prototype,"handleDisabledChange",1);i([_("step",{waitUntilFirstUpdate:!0})],e.prototype,"handleStepChange",1);i([_("value",{waitUntilFirstUpdate:!0})],e.prototype,"handleValueChange",1);e.define("sl-input");var G=Object.defineProperty,J=Object.getOwnPropertyDescriptor,v=(t,o,r,u)=>{for(var l=u>1?void 0:u?J(o,r):o,d=t.length-1,h;d>=0;d--)(h=t[d])&&(l=(u?h(o,r,l):h(l))||l);return u&&l&&G(o,r,l),l};let f=class extends D{constructor(){super(...arguments),this.open=!1,this.filter="",this.off=null,this.opener=null}connectedCallback(){super.connectedCallback(),this.off=c.state.subscribe(()=>this.requestUpdate())}disconnectedCallback(){super.disconnectedCallback(),this.off?.()}updated(t){if(t.has("open")&&this.open){const o=c.state.get();!o.loaded&&!o.loading&&c.load(),this.updateComplete.then(()=>requestAnimationFrame(()=>this.renderRoot.querySelector("#tut-filter")?.focus()))}}async retryLoad(){await c.load();const t=c.state.get();!t.loaded||t.loadError||(await this.updateComplete,this.renderRoot.querySelector("#tut-filter")?.focus(),P(`Progress loaded, ${this.doneCount()} of ${g.length+y.length} done`,{from:"chrome"}))}async clearFilter(){this.filter="",await this.updateComplete,this.renderRoot.querySelector("#tut-filter")?.focus()}doneCount(){return g.filter(t=>c.statusOf(t.id)==="done").length}close(){this.dispatchEvent(new CustomEvent("hud-close",{bubbles:!0,composed:!0}))}start(t,o=!1){o&&c.set(t.id,null),this.close(),O.start(t.id,{trigger:this.opener})}fits(t){const o=this.filter.trim().toLowerCase();return!o||t.title.toLowerCase().includes(o)||(t.summary??"").toLowerCase().includes(o)}primaryId(t){const o=r=>c.statusOf(r.id);return(t.find(r=>o(r)==="in_progress")??t.find(r=>o(r)==="new"))?.id??null}row(t,o){const r=c.statusOf(t.id),u=L(t),l=r==="done"?"ok":r==="in_progress"?"accent":"neutral",d=r==="in_progress"?"Resume":r==="done"?"Start again":"Start";return n`<li class="row" data-testid="tut-row" data-id=${t.id}>
      <div>
        <div class="title" id="tut-t-${t.id}">${t.title}</div>
        <div class="meta">
          <span data-testid="tut-duration">~${t.minutes} min</span>
          ${r==="unknown"?m:n`<hud-chip tone=${l} data-testid="tut-status">${u}${r==="done"?n`<span aria-hidden="true"> ✓</span>`:m}</hud-chip>`}
        </div>
      </div>
      <div class="acts">
        ${r==="in_progress"?n`<button type="button" class="btn sm ghost" data-testid="tut-restart" aria-label="Restart ${t.title} from step 1" @click=${()=>this.start(t,!0)}>Restart</button>`:m}
        <button type="button" class="btn sm ${o?"primary":""}" data-testid="tut-start" aria-describedby="tut-t-${t.id}" @click=${()=>this.start(t,r==="done")}>${d}</button>
      </div>
      <p class="summary">${t.summary}</p>
    </li>`}body(){const t=c.state.get(),o=g.filter(a=>this.fits(a)),r=this.doneCount(),u=g.length+y.length,l=w.map(a=>({g:a,items:o.filter(b=>U(b.area)?.group===a)})).filter(a=>a.items.length),d=this.primaryId(l.flatMap(a=>a.items)),h=y.filter(a=>this.fits(a));return n`<p class="intro">
        Hands-on, on the real screen; risky steps use demo data.<hud-info-tip
          in-modal
          label="About tutorials"
          text="Hands-on tutorials: you do each step on the real screen, and risky steps run on demo data, so nothing is sent, deleted or built for real."
        ></hud-info-tip>
      </p>
      ${t.loadError?n`<hud-error
            variant="banner"
            heading="Couldn't load your tutorial progress"
            message="The app couldn't read which tutorials you have done. Check the server is running, then Retry."
            note="Every tutorial still works; only its status is hidden until it loads."
            @hud-retry=${()=>{this.retryLoad()}}
          ></hud-error>`:m}
      <div class="tools filter-row">
        <sl-input
          id="tut-filter"
          type="search"
          clearable
          data-testid="tut-filter"
          placeholder="Filter tutorials"
          aria-label="Filter tutorials"
          .value=${this.filter}
          @sl-input=${a=>this.filter=a.target.value}
          @sl-clear=${()=>this.filter=""}
          ><sl-icon slot="prefix" name="search" aria-hidden="true"></sl-icon
        ></sl-input>
        <span class="count" data-testid="tut-count" role="status">${t.loaded?`${r} of ${u} done`:t.loading?"Loading progress…":""}</span>
        <!-- Round 12 (a0-3): how many the filter shows, said politely and apart from "n of m done". -->
        <span class="sr-only" data-testid="tut-shown" role="status">${this.filter.trim()&&o.length+h.length?`Showing ${o.length+h.length} of ${u} tutorials`:""}</span>
      </div>
      ${l.length?l.map(({g:a,items:b})=>n`<section aria-labelledby="tut-g-${w.indexOf(a)}"><h3 id="tut-g-${w.indexOf(a)}">${a}</h3><ul>${b.map($=>this.row($,$.id===d))}</ul></section>`):n`<hud-state data-testid="tut-empty" role="status" heading="No tutorial matches “${this.filter.trim()}”" message="Try another word, or clear the filter to see them all."
            ><button slot="action" type="button" class="btn sm" data-testid="tut-clear-filter" @click=${()=>this.clearFilter()}>Clear filter</button></hud-state
          >`}
      ${h.length?n`<details class="disclosure planned" data-testid="tut-planned">
            <summary>Coming in this release (${h.length})</summary>
            <ul>${h.map(a=>n`<li>${a.title} <span class="meta">· ${N.find(b=>b.id===a.area)?.label??""}</span></li>`)}</ul>
          </details>`:m}
      <div class="foot">
        <button
          type="button"
          class="btn sm ghost"
          data-testid="tut-shortcuts"
          @click=${()=>{this.close(),q(H.shortcutsOpen)}}
        >
          <sl-icon name="keyboard" aria-hidden="true"></sl-icon>Keyboard shortcuts
        </button>
      </div>`}render(){return n`<hud-drawer label="Tutorials" .open=${this.open} @hud-drawer-close=${()=>this.close()}>
      <div data-testid="tutorials-hub">${this.open?this.body():m}</div>
    </hud-drawer>`}};f.styles=[j,k`
      .intro {
        margin: 0 0 var(--sp-3);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .tools {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-3);
        margin-bottom: var(--sp-4);
      }
      /*
       * Round 11 (Y9): the filter stays under the drawer's header while the list scrolls, so its
       * focus ring is never cut off. It sticks at the top of the drawer body's padding box (its top
       * padding is taken back), so no row shows above it;
       * its own padding leaves room for the ring.
       */
      .filter-row {
        position: sticky;
        top: calc(-1 * var(--sp-4));
        z-index: 1;
        margin-top: calc(-1 * var(--sp-2));
        padding-block: var(--sp-2);
        background: var(--panel);
        /* p8-15: rows scroll under it, so it ends with a divider. */
        border-bottom: var(--border);
      }
      .tools sl-input {
        flex: 1;
        min-width: 0;
      }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .count {
        color: var(--muted);
        font-size: var(--fs-sm);
        white-space: nowrap;
      }
      h3 {
        margin: var(--sp-4) 0 var(--sp-2);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
        color: var(--muted);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: var(--sp-2);
      }
      li.row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: var(--sp-1) var(--sp-3);
        align-items: center;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .title {
        font-weight: var(--fw-strong);
      }
      .meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .summary {
        grid-column: 1 / -1;
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .acts {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: var(--sp-2);
        grid-row: 1 / span 2;
        grid-column: 2;
      }
      /* p8-3: on a phone the actions get a row of their own under the summary (Restart + Resume overflowed). */
      @media (max-width: 599px) {
        li.row {
          grid-template-columns: minmax(0, 1fr);
        }
        li.row .acts {
          grid-row: auto;
          grid-column: 1;
          justify-content: flex-start;
          order: 3;
        }
        li.row .summary {
          order: 2;
        }
      }
      hud-state {
        margin-top: var(--sp-2);
      }
      details.planned {
        margin-top: var(--sp-4);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      details.planned ul {
        gap: var(--sp-1);
      }
      .foot {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
        margin-top: var(--sp-6);
        padding-top: var(--sp-3);
        border-top: var(--border);
      }
    `];v([s({type:Boolean})],f.prototype,"open",2);v([C()],f.prototype,"filter",2);v([s({attribute:!1})],f.prototype,"opener",2);f=v([K("hud-tutorials-hub")],f);export{f as HudTutorialsHub};
