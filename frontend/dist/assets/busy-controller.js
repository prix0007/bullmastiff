import{d as o,c,A as i,C as l,e as r,al as u}from"./app.js";const h=500;class d{constructor(t,s=""){this.host=t,this.label=s,this.busy=!1,this.error="",this.note="",this.elapsedMs=0,this.ctrl=null,this.timer=null,this.last=null,t.addController(this)}get seconds(){return Math.floor(this.elapsedMs/1e3)}hostConnected(){}hostDisconnected(){this.stopTimer(),this.ctrl?.abort(),this.ctrl=null,this.busy=!1}async attempt(t){if(this.busy)return null;const s=new AbortController;this.ctrl=s,this.last=t,this.busy=!0,this.error="",this.note="",this.elapsedMs=0;const n=Date.now();this.timer=setInterval(()=>{this.elapsedMs=Date.now()-n,this.host.requestUpdate()},h),this.host.requestUpdate();try{const a=await t(s.signal);return this.ctrl!==s||s.signal.aborted?{ok:!1,aborted:!0}:(this.settle(),{ok:!0,value:a})}catch(a){return this.ctrl!==s||s.signal.aborted||o(a)?(this.ctrl===s&&this.settle(),{ok:!1,aborted:!0}):(this.settle(),{ok:!1,aborted:!1,error:a instanceof Error?a:new Error(String(a))})}}async run(t){const s=await this.attempt(t);if(s){if(s.ok)return s.value;s.aborted||(this.error=s.error.message||"Something went wrong",this.host.requestUpdate())}}retry(){const t=this.last;return t?this.run(t):Promise.resolve(void 0)}cancel(t=!1){if(!this.busy||!this.ctrl)return;const s=this.ctrl;this.ctrl=null,s.abort(),this.settle(),t||(this.note="Cancelled.",this.label&&c(`${this.label} cancelled`)),this.host.requestUpdate()}clear(){this.error="",this.note="",this.host.requestUpdate()}settle(){this.stopTimer(),this.busy=!1,this.ctrl=null,this.host.requestUpdate()}stopTimer(){this.timer&&clearInterval(this.timer),this.timer=null}}function p(e,t){const s=e.busy,n=s?t.busyLabel||(typeof t.label=="string"?`${t.label}…`:"Working…"):t.label,a=`btn ${t.variant??"secondary"} ${t.size??"md"}`;return r`<span class="busy ${t.wrapClass??""}">
    <button
      type="button"
      class=${a}
      data-testid=${t.testid}
      data-tutorial=${l(t.tutorial)}
      ?disabled=${!!t.disabled}
      title=${l(t.title)}
      aria-label=${l(t.ariaLabel)}
      aria-describedby=${l(t.describedby)}
      aria-busy=${s?"true":"false"}
      aria-disabled=${s?"true":i}
      @click=${()=>{e.busy||t.onRun()}}
    >
      ${s?r`<span class="spin" aria-hidden="true"></span>`:t.icon?r`<sl-icon name=${t.icon} aria-hidden="true"></sl-icon>`:i}${n}
    </button>
    ${s&&e.elapsedMs>=1e3?r`<span class="elapsed" role="timer" aria-label="Elapsed">${u(e.elapsedMs)}</span>`:i}
    ${s&&t.cancellable?r`<button type="button" class="btn ghost sm cancel" aria-label="Cancel ${e.label}" @click=${()=>e.cancel()}>Cancel</button>`:i}
    ${!s&&e.note?r`<span class="note" role="status">${e.note}</span>`:i}
    ${!s&&e.error?r`<span class="error" role="alert"
          ><span>${e.error}</span>
          ${t.retry===!1?i:r`<button type="button" class="btn sm retry" @click=${()=>{e.retry()}}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>`}</span
        >`:i}
  </span>`}function f(e){return r`<span class="lbl">${e.lead}<span class="obj">${e.object}</span>${e.tail}</span>`}export{d as B,p as b,f as c};
