import{q as u,n as h,r as p,i as f,A as d,e as r,t as m}from"./app.js";var b=Object.defineProperty,x=Object.getOwnPropertyDescriptor,o=(t,i,s,n)=>{for(var l=n>1?void 0:n?x(i,s):i,a=t.length-1,c;a>=0;a--)(c=t[a])&&(l=(n?c(i,s,l):c(l))||l);return n&&l&&b(i,s,l),l};const v=80;let e=class extends f{constructor(){super(...arguments),this.text="",this.lines=1,this.inModal=!1,this.clipped=!1,this.expanded=!1,this.full="",this.sizes=null,this.edits=null,this.ownTitle=null,this.callerTitle=null,this.schedule=()=>{clearTimeout(this.timer),this.timer=setTimeout(()=>this.measure(),v)},this.toggle=()=>{this.expanded=!this.expanded}}connectedCallback(){super.connectedCallback(),typeof ResizeObserver<"u"&&(this.sizes=new ResizeObserver(()=>this.schedule()),this.sizes.observe(this)),typeof MutationObserver<"u"&&(this.edits=new MutationObserver(()=>this.schedule()),this.edits.observe(this,{childList:!0,characterData:!0,subtree:!0}))}disconnectedCallback(){super.disconnectedCallback(),this.sizes?.disconnect(),this.edits?.disconnect(),this.sizes=this.edits=null,clearTimeout(this.timer)}fullText(){return(this.text||this.textContent||"").replace(/\s+/g," ").trim()}measure(){clearTimeout(this.timer),this.full=this.fullText();const t=this.renderRoot?.querySelector(".text");!t||this.expanded||!t.clientWidth&&!t.clientHeight||(this.clipped=this.lines>1?t.scrollHeight>t.clientHeight+1:t.scrollWidth>t.clientWidth+1,this.syncTitle())}willUpdate(t){(t.has("text")||!this.hasUpdated)&&(this.full=this.fullText())}updated(t){t.has("lines")&&this.style.setProperty("--hud-clamp-lines",String(Math.max(1,Math.floor(this.lines)||1))),(t.has("text")||t.has("lines")||t.has("expanded"))&&this.schedule(),this.syncTitle()}syncTitle(){this.clipped&&this.lines<=1&&this.full?(this.ownTitle===null&&(this.callerTitle=this.getAttribute("title")),this.getAttribute("title")!==this.full&&this.setAttribute("title",this.full),this.ownTitle=this.full):this.ownTitle!==null&&(this.getAttribute("title")===this.ownTitle&&(this.callerTitle===null?this.removeAttribute("title"):this.setAttribute("title",this.callerTitle)),this.ownTitle=this.callerTitle=null)}render(){const t=this.lines>1,i=!t&&this.clipped,s=r`<span class="text ${t?"multi":"one"}" part="text" id="clamp-text" tabindex=${i?"0":d}
      >${this.text?this.text:r`<slot @slotchange=${this.schedule}></slot>`}</span
    >`;if(!t)return i&&!this.inModal?r`<sl-tooltip content=${this.full} trigger="focus" placement="top" hoist>${s}</sl-tooltip>`:s;const n=this.clipped||this.expanded;return r`${s}${n?r`<button type="button" class="more" part="toggle" aria-controls="clamp-text" aria-expanded=${this.expanded?"true":"false"} @click=${this.toggle}>
          ${this.expanded?"Show less":"Show more"}
        </button>`:d}`}};e.styles=u`
    :host {
      display: block;
      min-width: 0;
      max-width: 100%;
    }
    :host([hidden]) {
      display: none;
    }
    .text {
      display: block;
      min-width: 0;
    }
    .one {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .multi {
      display: -webkit-box;
      overflow: hidden;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: var(--hud-clamp-lines, 2);
      line-clamp: var(--hud-clamp-lines, 2);
      overflow-wrap: anywhere;
    }
    :host([expanded]) .multi {
      display: block;
      overflow: visible;
      -webkit-line-clamp: unset;
      line-clamp: none;
    }
    .text:focus-visible,
    .more:focus-visible {
      outline: var(--focus-outline);
      outline-offset: var(--focus-outline-offset);
      border-radius: var(--radius-sm);
    }
    .more {
      display: inline-flex;
      align-items: center;
      min-height: var(--target-min);
      padding: 0;
      border: 0;
      background: none;
      color: var(--info);
      font: inherit;
      font-size: var(--fs-xs);
      font-weight: var(--fw-strong);
      cursor: pointer;
    }
    .more:hover {
      text-decoration: underline;
    }
  `;o([h()],e.prototype,"text",2);o([h({type:Number})],e.prototype,"lines",2);o([h({type:Boolean,reflect:!0,attribute:"in-modal"})],e.prototype,"inModal",2);o([h({type:Boolean,reflect:!0})],e.prototype,"clipped",2);o([h({type:Boolean,reflect:!0})],e.prototype,"expanded",2);o([p()],e.prototype,"full",2);e=o([m("hud-clamp")],e);
