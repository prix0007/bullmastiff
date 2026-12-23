import{Q as u,q as h,n as s,i as b,bd as f,ab as y,be as v,A as p,aa as m,c as $,e as c,t as _}from"./app.js";var I=Object.defineProperty,g=Object.getOwnPropertyDescriptor,t=(l,a,n,r)=>{for(var i=r>1?void 0:r?g(a,n):a,o=l.length-1,d;o>=0;o--)(d=l[o])&&(i=(r?d(a,n,i):d(i))||i);return r&&i&&I(a,n,i),i};let T=0,e=class extends b{constructor(){super(...arguments),this.label="",this.icon="",this.variant="secondary",this.size="md",this.need=f,this.fix=y,this.message=v,this.buttonTestid="",this.noteId=`ai-needed-${++T}`}focus(){this.renderRoot.querySelector("button")?.focus()}render(){return c`<button
        type="button"
        class="btn ${this.variant} ${this.size}"
        data-testid=${this.buttonTestid||p}
        aria-disabled="true"
        aria-describedby=${this.noteId}
        @click=${()=>$(this.message)}
      >
        ${this.icon?c`<sl-icon name=${this.icon} aria-hidden="true"></sl-icon>`:p}${this.label}
      </button>
      <span class="need" id=${this.noteId}>${this.need} · <a href=${m}>${this.fix}</a></span>`}};e.styles=[u,h`
      :host {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
      }
      .btn[aria-disabled='true'] {
        opacity: 0.6;
        cursor: not-allowed;
      }
      .need {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .need a {
        color: var(--info);
        display: inline-flex;
        align-items: center;
        min-block-size: var(--target-min);
      }
    `];t([s()],e.prototype,"label",2);t([s()],e.prototype,"icon",2);t([s({reflect:!0})],e.prototype,"variant",2);t([s({reflect:!0})],e.prototype,"size",2);t([s()],e.prototype,"need",2);t([s()],e.prototype,"fix",2);t([s()],e.prototype,"message",2);t([s({attribute:"button-testid"})],e.prototype,"buttonTestid",2);e=t([_("hud-ai-needed")],e);
