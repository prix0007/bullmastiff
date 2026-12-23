import{Q as d,q as y,n as i,r as l,i as f,c as b,d as m,g as v,A as o,e as a,al as $,t as g}from"./app.js";var w=Object.defineProperty,E=Object.getOwnPropertyDescriptor,r=(t,s,c,h)=>{for(var n=h>1?void 0:h?E(s,c):s,u=t.length-1,p;u>=0;u--)(p=t[u])&&(n=(h?p(s,c,n):p(n))||n);return h&&n&&w(s,c,n),n};const M=500;let e=class extends f{constructor(){super(...arguments),this.label="",this.busyLabel="",this.doneMessage="",this.variant="secondary",this.size="md",this.icon="",this.cancellable=!1,this.noInlineError=!1,this.disabled=!1,this.action=null,this.anchor="",this.phase="idle",this.elapsedMs=0,this.error="",this.retryable=!0,this.note="",this.ctrl=null,this.timer=null,this.started=0}get busy(){return this.phase==="busy"}async run(){if(this.phase==="busy"||this.disabled||!this.action)return;const t=new AbortController;this.ctrl=t,this.phase="busy",this.error="",this.note="",this.started=Date.now(),this.elapsedMs=0,this.timer=setInterval(()=>{this.elapsedMs=Date.now()-this.started},M);try{const s=await this.action(t.signal);if(this.ctrl!==t)return;this.finish(),this.doneMessage&&b(this.doneMessage),this.dispatchEvent(new CustomEvent("hud-done",{detail:s,bubbles:!0,composed:!0}))}catch(s){if(this.ctrl!==t||t.signal.aborted)return;if(m(s)){this.ctrl=null,this.finish();return}this.finish(),this.phase="error",this.error=s instanceof Error&&s.message?s.message:"Something went wrong",this.retryable=!(s instanceof v)||s.retryable,this.dispatchEvent(new CustomEvent("hud-error",{detail:s,bubbles:!0,composed:!0}))}}cancel(){if(this.phase!=="busy"||!this.ctrl)return;const t=this.hasFocusWithin(),s=this.ctrl;this.ctrl=null,s.abort(),this.finish(),this.note="Cancelled.",b(`${this.label} cancelled`),this.dispatchEvent(new CustomEvent("hud-cancel",{bubbles:!0,composed:!0})),t&&this.focusMain()}retry(){const t=this.hasFocusWithin();this.run(),t&&this.focusMain()}hasFocusWithin(){return this.shadowRoot?.activeElement!=null}async focusMain(){await this.updateComplete,this.renderRoot.querySelector("button.main")?.focus()}finish(){this.timer&&clearInterval(this.timer),this.timer=null,this.phase="idle"}disconnectedCallback(){super.disconnectedCallback(),this.timer&&clearInterval(this.timer),this.ctrl?.abort()}render(){const t=this.phase==="busy",s=t?this.busyLabel||`${this.label}…`:this.label;return a`
      <button
        type="button"
        part="button"
        data-tutorial=${this.anchor||o}
        class="btn main ${this.variant} ${this.size}"
        aria-busy=${t?"true":"false"}
        aria-disabled=${t||this.disabled?"true":"false"}
        @click=${()=>{this.run()}}
      >
        ${t?a`<span class="spin" aria-hidden="true"></span>`:this.icon?a`<sl-icon name=${this.icon} aria-hidden="true"></sl-icon>`:o}${s}
      </button>
      ${t&&this.elapsedMs>=1e3?a`<span class="elapsed" role="timer" aria-label="Elapsed">${$(this.elapsedMs)}</span>`:o}
      ${t&&this.cancellable?a`<button type="button" class="btn ghost sm cancel" aria-label="Cancel ${this.label}" @click=${()=>this.cancel()}>Cancel</button>`:o}
      ${this.note&&!t?a`<span class="note" role="status">${this.note}</span>`:o}
      ${this.phase==="error"&&!this.noInlineError?a`<p class="error" role="alert">
            <span>${this.error}</span>
            ${this.retryable?a`<button type="button" class="btn sm retry" @click=${()=>this.retry()}>
                  <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry
                </button>`:o}
          </p>`:o}
    `}};e.styles=[d,y`
      :host {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .elapsed {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-variant-numeric: tabular-nums;
      }
      .note {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .error {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
        margin: 0;
        color: var(--bad);
        font-size: var(--fs-sm);
      }
    `];r([i()],e.prototype,"label",2);r([i({attribute:"busy-label"})],e.prototype,"busyLabel",2);r([i({attribute:"done-message"})],e.prototype,"doneMessage",2);r([i({reflect:!0})],e.prototype,"variant",2);r([i({reflect:!0})],e.prototype,"size",2);r([i()],e.prototype,"icon",2);r([i({type:Boolean})],e.prototype,"cancellable",2);r([i({type:Boolean,attribute:"no-inline-error"})],e.prototype,"noInlineError",2);r([i({type:Boolean,reflect:!0})],e.prototype,"disabled",2);r([i({attribute:!1})],e.prototype,"action",2);r([i({attribute:!1})],e.prototype,"anchor",2);r([l()],e.prototype,"phase",2);r([l()],e.prototype,"elapsedMs",2);r([l()],e.prototype,"error",2);r([l()],e.prototype,"retryable",2);r([l()],e.prototype,"note",2);e=r([g("hud-busy-button")],e);
