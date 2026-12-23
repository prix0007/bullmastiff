import{Q as m,q as u,n as l,r as c,i as h,cw as f,b as d,A as y,e as b,t as g}from"./app.js";var w=Object.defineProperty,v=Object.getOwnPropertyDescriptor,o=(p,r,i,s)=>{for(var t=s>1?void 0:s?v(r,i):r,a=p.length-1,n;a>=0;a--)(n=p[a])&&(t=(s?n(r,i,t):n(t))||t);return s&&t&&w(r,i,t),t};let e=class extends h{constructor(){super(...arguments),this.open=!1,this.mac=f,this.error=""}async openSettings(){this.error="";try{await d.apply.openBrowserPermission()}catch{this.error="Couldn't open System Settings. Follow step 1 yourself."}}render(){return this.mac?b`<details ?open=${this.open} data-testid="browser-permission">
      <summary>Did macOS block it? Allow Bullmastiff</summary>
      <p>If the browser opened, you can leave this off. If macOS stopped it:</p>
      <ol>
        <li>Open <strong>System Settings → Privacy &amp; Security → App Management</strong>.</li>
        <li>Turn on <strong>Bullmastiff</strong>, or your terminal app if you started it from there.</li>
        <li>Quit Bullmastiff, open it again, then run the test here.</li>
      </ol>
      <button type="button" class="btn" data-testid="browser-permission-open" @click=${()=>{this.openSettings()}}>Open App Management</button>
      <p role="alert" data-testid="browser-permission-error">${this.error}</p>
      <p class="note">It happens when the browser updates itself: macOS counts that as Bullmastiff.</p>
    </details>`:y}};e.styles=[m,u`
      :host {
        display: block;
        margin-block: var(--sp-3);
      }
      summary {
        cursor: pointer;
        min-height: var(--target-min);
      }
      p,
      ol {
        margin: var(--sp-2) 0;
        max-width: 68ch;
      }
      ol {
        padding-inline-start: var(--sp-5);
      }
      li + li {
        margin-top: var(--sp-1);
      }
      .note {
        color: var(--muted);
      }
    `];o([l({type:Boolean})],e.prototype,"open",2);o([l({attribute:!1})],e.prototype,"mac",2);o([c()],e.prototype,"error",2);e=o([g("hud-browser-permission")],e);
