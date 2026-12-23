import{i as o,q as i,n as d}from"./app.js";var h=Object.defineProperty,f=(t,r,s,u)=>{for(var e=void 0,a=t.length-1,n;a>=0;a--)(n=t[a])&&(e=n(r,s,e)||e);return e&&h(r,s,e),e};class l extends o{constructor(){super(...arguments),this.route=[]}static{this.styles=i`
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }
    :host {
      display: block;
    }
    :host([hidden]) {
      display: none;
    }
    h1 {
      margin: 0 0 var(--sp-4);
      font-size: var(--fs-xl);
      font-weight: var(--fw-strong);
      letter-spacing: var(--track-head);
      text-transform: uppercase;
    }
    /* The stage heading row: the h1 and its "Learn this" tutorial entry (add-feature-tutorials). */
    .stage-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--sp-3);
      margin: 0 0 var(--sp-4);
    }
    .stage-head h1 {
      margin: 0;
    }
    /* Focused programmatically after navigation (for screen readers): no ring on a heading, also
       when the navigation was by keyboard (:focus-visible; audit round 4, S10). */
    h1[tabindex='-1']:focus,
    h1[tabindex='-1']:focus-visible {
      outline: none;
      box-shadow: none;
    }
  `}focusHeading(){this.renderRoot.querySelector("h1")?.focus()}}f([d({attribute:!1})],l.prototype,"route");export{l as S};
