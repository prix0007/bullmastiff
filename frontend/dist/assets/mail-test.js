import{n as c,t as R,i as T,a as Q,A as l,e as a,c8 as V,r as p,bG as I,c9 as q,c as b,ca as Z,cb as A,cc as ee,cd as P,bY as te,ce as se,cf as M,cg as ie,ch as re,ci as oe,bQ as ae,cj as le,ck as ne,cl as Y,cm as j,bH as S,cn as F,co as de,cp as ce,cq as _,cr as he,cs as ue,W as pe,Y as me,b as N,d as U,bP as B,ct as fe,a2 as H}from"./app.js";var $e=Object.defineProperty,be=Object.getOwnPropertyDescriptor,O=(e,t,s,i)=>{for(var r=i>1?void 0:i?be(t,s):t,o=e.length-1,n;o>=0;o--)(n=e[o])&&(r=(i?n(t,s,r):n(r))||r);return i&&r&&$e(t,s,r),r};let E=class extends T{constructor(){super(...arguments),this.status=null,this.skipped=[],this.labelledBy=""}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),Q(this)}act(e){this.dispatchEvent(new CustomEvent("hud-setup-action",{detail:{row:e},bubbles:!0,composed:!0}))}row(e){const t=e.progress&&e.progress.max>0?Math.round(e.progress.value/e.progress.max*100):null;return a`<li class="setup-row" data-testid="setup-row-${e.id}" data-done=${e.done?"true":"false"}>
      <sl-icon name=${e.done?"check2-circle":e.progress?"download":"clock"} aria-hidden="true"></sl-icon>
      <span class="what">
        <span class="label">${e.label}<span class="sr-only">: ${e.done?"done":"not done"}</span></span>
        <span class="state" data-testid="setup-row-${e.id}-state">${e.text}</span>
      </span>
      ${e.action?a`<span class="act"
            ><button type="button" class="btn sm" data-testid="setup-row-${e.id}-action" aria-label="${e.action}: ${e.label}" @click=${()=>this.act(e)}>${e.action}</button></span
          >`:a`<span class="act"></span>`}
      ${e.progress?a`<progress
            max=${e.progress.max}
            .value=${e.progress.value}
            aria-label="PDF engine download"
            aria-valuemin="0"
            aria-valuemax=${e.progress.max}
            aria-valuenow=${e.progress.value}
            aria-valuetext=${t===null?"Downloading":`${t}%`}
          ></progress>`:l}
    </li>`}render(){return this.status?a`<ul class="setup-list" data-testid="setup-checklist" aria-labelledby=${this.labelledBy||l} aria-label=${this.labelledBy?l:"Setup checklist"}>
      ${V(this.status,this.skipped).map(e=>this.row(e))}
    </ul>`:l}};O([c({attribute:!1})],E.prototype,"status",2);O([c({attribute:!1})],E.prototype,"skipped",2);O([c({attribute:"labelled-by"})],E.prototype,"labelledBy",2);E=O([R("hud-setup-checklist")],E);var ve=Object.defineProperty,ge=Object.getOwnPropertyDescriptor,v=(e,t,s,i)=>{for(var r=i>1?void 0:i?ge(t,s):t,o=e.length-1,n;o>=0;o--)(n=e[o])&&(r=(i?n(t,s,r):n(r))||r);return i&&r&&ve(t,s,r),r};const D=e=>le(e).map(t=>t===null?a`<wbr />`:t),ye="Tick at least one bullet, or untick this role.",ke="Tick at least one bullet, or untick this project.",K="Not imported (your profile has no place for them): ",we=/^(?:[•●○▪▫■□◦‣∙·*–—►▸➢➤✓✔◆♦❖\uf0b7-]|\d{1,2}[.)]) /u;let xe=0,f=class extends T{constructor(){super(...arguments),this.proposals=[],this.ticked=new Set,this.typed=void 0,this.notes=[],this.swapped=new Set,this.dropped=0,this.disabled=!1,this.roleErrors=new Set,this.uid=`ir${++xe}`}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),I(this)}checkRoles(){const e=q(this.proposals,this.ticked);return this.roleErrors=new Set(e),e.length?(this.updateComplete.then(()=>this.querySelector(`#${this.uid}-role-${CSS.escape(e[0])}`)?.focus()),!1):!0}showRoleError(e){this.roleErrors=new Set([e]),this.updateComplete.then(()=>this.querySelector(`#${this.uid}-role-${CSS.escape(e)}`)?.focus())}set(e,t){this.ticked=e,this.roleErrors.size&&(this.roleErrors=new Set(q(this.proposals,e).filter(s=>this.roleErrors.has(s)))),t&&b(t),this.dispatchEvent(new CustomEvent("hud-ticks-change",{detail:{ticked:e},bubbles:!0,composed:!0}))}swap(e){const t=Z(this.swapped,e.id);this.swapped=t;const s=A(e,t);s&&b(`Swapped: the title is now ${s.title||"(none)"}, the company ${s.company||"(none)"}.`),this.dispatchEvent(new CustomEvent("hud-swap-change",{detail:{swapped:t},bubbles:!0,composed:!0}))}check(e){const t=e.check==="title_or_company"?A(e,this.swapped):null;if(!t)return l;const s=this.swapped.has(e.id);return a`<div class="ir-check-note" id="${this.uid}-chk-${e.id}" data-testid="import-check-note-${e.id}">
      <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
      <span
        ><strong>Check: is this the title or the company?</strong> Title: ${t.title||"(none)"}. Company: ${t.company||"(none)"}.</span
      >
      ${t.title&&t.company?a`<button
        type="button"
        class="btn sm ir-swap"
        data-testid="import-swap-${e.id}"
        aria-pressed=${s?"true":"false"}
        ?disabled=${this.disabled}
        @click=${()=>this.swap(e)}
      >
        Swap title and company
      </button>`:l}
    </div>`}toggle(e,t){const s=ee(this.proposals,this.ticked,e,t);this.set(s.ticked,s.message)}selectable(e,t){return e.items.flatMap(s=>[s.proposal,...s.bullets]).filter(s=>s.status!=="same"&&!t.has(s.id)).map(s=>s.id)}selectAll(e,t,s){const i=new Set(this.ticked);for(const r of this.selectable(e,s))t?i.add(r):i.delete(r);this.set(i,t?`Ticked every ${P[e.section].toLowerCase()} entry.`:`Unticked every ${P[e.section].toLowerCase()} entry.`)}excerpt(e,t){const[s,i]=e.match,r=s>=0&&i>s&&i<=e.excerpt.length,o=e.field==="bullet"?we.exec(e.excerpt)?.[0].length??0:0,n=r&&o<=s?o:0,u=n?a`<span aria-hidden="true">${e.excerpt.slice(0,n)}</span>`:l;return a`<blockquote class="ir-excerpt" id="${this.uid}-ex-${e.id}" data-testid="import-excerpt-${e.id}" data-tutorial=${t?"import-excerpt":l}>
      <span class="sr-only">From your resume: </span>${r?a`${u}${e.excerpt.slice(n,s)}<mark>${e.excerpt.slice(s,i)}</mark>${e.excerpt.slice(i)}`:e.excerpt}
    </blockquote>`}replaces(e){return e.status==="replaces"&&!!e.current&&!te(e.current)}item(e,t,s,i=l){const r=t.get(e.id),o=this.disabled||!!r||e.status==="same",n=!r&&this.ticked.has(e.id),u=(e.field==="role"||e.field==="project")&&this.roleErrors.has(e.id),$=`${this.uid}-role-${e.id}`,w=e.field==="role"&&e.check==="title_or_company",y=se(e)?.link,d=[`${this.uid}-ex-${e.id}`,w?`${this.uid}-chk-${e.id}`:"",y?`${this.uid}-link-${e.id}`:"",r?`${this.uid}-typed-${e.id}`:"",this.replaces(e)?`${this.uid}-rep-${e.id}`:"",u?$:""].filter(Boolean).join(" "),L=e.field==="role"&&s.role?"import-check-role":e.field==="bullet"&&s.bullet?"import-check-bullet":void 0;return a`<li class="ir-item ${e.field==="bullet"?"bullet":""} ${r?"typed":""}" data-testid="import-item" data-id=${e.id}>
      <div class="ir-main">
        <label class="ir-check">
          <input
            type="checkbox"
            class="check"
            data-testid="import-check-${e.id}"
            data-tutorial=${L??l}
            .checked=${n}
            ?disabled=${o}
            aria-describedby=${d}
            aria-invalid=${u?"true":l}
            @change=${C=>this.toggle(e.id,C.target.checked)}
          />
          <span class="ir-value">${D(M(e,this.swapped))}</span>
        </label>
        ${w?this.check(e):l}
        ${y?a`<div class="ir-note" id="${this.uid}-link-${e.id}" data-testid="import-project-link-${e.id}">Link: ${D(y)}</div>`:l}
        ${this.replaces(e)?a`<div class="ir-note" id="${this.uid}-rep-${e.id}">Replaces: ${D(e.current)}</div>`:l}
        ${e.status==="merges"?a`<div class="ir-note">Adds the missing items to your ${e.fields&&"category"in e.fields?e.fields.category:""} group.</div>`:l}
        ${r?a`<div class="ir-note" id="${this.uid}-typed-${e.id}">You typed this in step ${r}</div>`:l}
        ${u?a`<div class="field-error" id=${$} tabindex="-1" role="alert" data-testid="import-role-error">${e.field==="project"?ke:ye}</div>`:l}
      </div>
      ${this.excerpt(e,s.excerpt)} ${i}
    </li>`}group(e,t,s){const i=P[e.section],r=e.items.length+e.same.filter(d=>d.field!=="bullet").length,o=this.selectable(e,t),n=e.items.flatMap(d=>[d.proposal,...d.bullets]).filter(d=>t.has(d.id)).length,u=o.filter(d=>this.ticked.has(d)).length;let $=!0;const w=e.items.map(d=>{const L=!s.used;s.used=!0;const C=d.proposal.field==="role",X=d.bullets.length?a`<ul class="ir-bullets" aria-label="Bullets for ${ie(d.proposal,this.swapped)}">
            ${d.bullets.map((W,J)=>this.item(W,t,{excerpt:!1,role:!1,bullet:$&&J===0}))}
          </ul>`:l,G=this.item(d.proposal,t,{excerpt:L,role:C&&$,bullet:!1},X);return C&&($=!1),G}),y=e.same.filter(d=>d.field!=="bullet");return a`<fieldset class="ir-section" data-testid="import-section-${e.section}">
      <legend>${i} (${r} found)</legend>
      ${o.length>1?a`<sl-checkbox
            class="ir-all"
            data-testid="import-all-${e.section}"
            .checked=${u===o.length}
            .indeterminate=${u>0&&u<o.length}
            ?disabled=${this.disabled}
            @sl-change=${d=>this.selectAll(e,d.target.checked,t)}
            >Select all ${i.toLowerCase()}${n?a`<span class="ir-all-note"> (except ${n} you typed)</span>`:l}</sl-checkbox
          >`:l}
      ${w.length?a`<ul class="ir-list">${w}</ul>`:l}
      ${y.length?a`<details class="disclosure ir-same">
            <summary>${y.length} already in your profile</summary>
            <ul>
              ${e.same.map(d=>a`<li class=${d.field==="bullet"?"bullet":""}>${D(M(d,this.swapped))}</li>`)}
            </ul>
          </details>`:l}
    </fieldset>`}render(){const e=re(this.proposals,this.typed),t=oe(this.proposals),s={used:!1},i=this.notes.find(o=>o.startsWith(K)),r=this.notes.filter(o=>o!==i);return a`<div class="ir">
      ${i?a`<div class="ir-callout info" role="note" data-testid="import-not-imported">
            <sl-icon name="info-circle" aria-hidden="true"></sl-icon>
            <p><strong>Not imported</strong> ${i.slice(K.length).replace(/\.$/,"")}. Your profile has no place for these sections; add these yourself in Settings → Profile if you need them.</p>
          </div>`:l}
      ${r.length?a`<ul class="ir-notes" data-testid="import-notes">
            ${r.map(o=>a`<li>${o}</li>`)}
          </ul>`:l}
      ${this.dropped>0?a`<p class="ir-dropped" data-testid="import-dropped">
            ${this.dropped===1?"1 entry from the file was":`${this.dropped} entries from the file were`} left out: we only propose text we can match word for word and
            check. Add anything missing yourself in Settings → Profile.
          </p>`:l}
      ${t.length&&!ae(this.proposals)?a`<p class="ir-nothing" data-testid="import-nothing-new" role="status">
            <sl-icon name="check2" aria-hidden="true"></sl-icon>Nothing new: everything in this file is already in your profile.
          </p>`:l}
      ${t.length?t.map(o=>this.group(o,e,s)):a`<p class="ir-empty" data-testid="import-empty">Nothing in this file matched a section we read (details, headline, summary, links, roles, projects, education, skills, certifications).</p>`}
    </div>`}};v([c({attribute:!1})],f.prototype,"proposals",2);v([c({attribute:!1})],f.prototype,"ticked",2);v([c({attribute:!1})],f.prototype,"typed",2);v([c({attribute:!1})],f.prototype,"notes",2);v([c({attribute:!1})],f.prototype,"swapped",2);v([c({type:Number})],f.prototype,"dropped",2);v([c({type:Boolean})],f.prototype,"disabled",2);v([p()],f.prototype,"roleErrors",2);f=v([R("hud-import-review")],f);var Ee=Object.defineProperty,Ce=Object.getOwnPropertyDescriptor,k=(e,t,s,i)=>{for(var r=i>1?void 0:i?Ce(t,s):t,o=e.length-1,n;o>=0;o--)(n=e[o])&&(r=(i?n(t,s,r):n(r))||r);return i&&r&&Ee(t,s,r),r};let Se=0;function z(e,t){const s={...e},i=Y(t)["links.other"];return i?s["links.other"]=i:delete s["links.other"],s}let g=class extends T{constructor(){super(...arguments),this.value=ne(),this.needsHttps=new Set,this.anchors=!1,this.disabled=!1,this.errors={},this.uid=`lf${++Se}`,this.ownChange=!1}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),I(this)}willUpdate(e){e.has("value")&&e.get("value")!==void 0&&!this.ownChange&&(this.errors={}),this.ownChange=!1}validate(){return this.errors=Y(this.value),this.errors}setErrors(e){const t=this.value.other.flatMap((i,r)=>i.label.trim()||i.url.trim()?[r]:[]),s={};for(const i of e){if(!i.field.startsWith("links."))continue;const r=/^links\.other\.(\d+)\.(label|url)$/.exec(i.field),o=r?`links.other.${t[Number(r[1])]??Number(r[1])}.${r[2]}`:i.field;s[o]={code:i.code,message:i.message}}this.errors=s}clearErrors(){this.errors={}}focusFirstError(){const t=[...j.map(s=>`links.${s}`),...this.value.other.flatMap((s,i)=>[`links.other.${i}.label`,`links.other.${i}.url`]),"links.other"].find(s=>this.errors[s]);if(!t)return!1;if(t==="links.other"){const s=this.value.other.length-1,i=this.querySelector(`[data-testid="src-other-remove-${s}"]`)??this.querySelector('[data-testid="src-other-add"]');return i?.focus(),!!i&&document.activeElement===i}return this.querySelector(`#${this.idFor(t)}`)?.focus(),!0}idFor(e){return`${this.uid}-${e.replace(/^links\./,"").replace(/\./g,"-")}`}commit(e,t){if(this.ownChange=!0,this.value=e,t.some(s=>this.errors[s])||this.errors["links.other"]){const s={...this.errors};for(const i of t)delete s[i];this.errors=z(s,e)}this.dispatchEvent(new CustomEvent("hud-links-change",{detail:{value:e},bubbles:!0,composed:!0}))}setKind(e,t){this.commit({...S(this.value),[e]:t},[`links.${e}`])}blurKind(e,t){const s=F(t.value);s!==t.value&&(t.value=s,this.setKind(e,s));const i=de(e,s);this.setError(`links.${e}`,i)}setError(e,t){const s={...this.errors};t?s[e]=t:delete s[e],this.errors=s}setOther(e,t,s){const i=S(this.value),r=i.other[e];r&&(r[t]=s,this.commit(i,[`links.other.${e}.${t}`]))}blurOtherUrl(e,t){const s=F(t.value);s!==t.value&&(t.value=s,this.setOther(e,"url",s));const i=this.value.other[e];i&&this.setError(`links.other.${e}.url`,ce(i).url)}addRow(){if(this.value.other.length>=_)return;const e=S(this.value);e.other.push({label:"",url:""}),this.commit(e,[]);const t=e.other.length-1;this.updateComplete.then(()=>this.querySelector(`#${this.idFor(`links.other.${t}.label`)}`)?.focus())}removeRow(e){const t=S(this.value);t.other.splice(e,1);const s={};for(const[i,r]of Object.entries(this.errors)){const o=/^links\.other\.(\d+)\.(label|url)$/.exec(i);o?Number(o[1])<e?s[i]=r:Number(o[1])>e&&(s[`links.other.${Number(o[1])-1}.${o[2]}`]=r):s[i]=r}this.errors=this.errors["links.other"]?z(s,t):s,this.commit(t,[]),this.updateComplete.then(()=>{const i=t.other.length?`#${this.idFor(`links.other.${Math.min(e,t.other.length-1)}.url`)}`:'[data-testid="src-other-add"]';this.querySelector(i)?.focus()})}input(e,t){const s=this.idFor(e),i=this.errors[e];return a`<div class="field src-field">
      <label class="field-label" for=${s}>${t.label}</label>
      <input
        id=${s}
        data-testid=${t.testid}
        data-tutorial=${t.anchor??l}
        type=${t.type}
        inputmode=${t.type==="url"?"url":l}
        autocomplete=${t.type==="url"?"url":"off"}
        spellcheck="false"
        maxlength=${t.max??2048}
        placeholder=${t.placeholder??l}
        .value=${t.value}
        ?disabled=${this.disabled}
        aria-invalid=${i?"true":"false"}
        aria-describedby=${i?`${s}-error`:l}
        @input=${r=>t.onInput(r.target.value)}
        @blur=${r=>t.onBlur?.(r.target)}
      />
      ${t.hint??l} ${i?a`<div class="field-error" id="${s}-error">${i.message}</div>`:l}
    </div>`}render(){const e=this.value,t=e.other.length>=_,s=this.errors["links.other"],i=`${this.uid}-other-error`;return a`<div class="src-links">
      <div class="src-known">
        ${j.map(r=>this.input(`links.${r}`,{label:ue[r],value:e[r],testid:`src-${r}`,type:"url",placeholder:he[r],anchor:this.anchors?`sources-${r}`:void 0,onInput:o=>this.setKind(r,o),onBlur:o=>this.blurKind(r,o),hint:this.needsHttps.has(e[r])?a`<hud-chip tone="warn" class="src-needs" data-testid="src-needs-https">Needs https</hud-chip>`:l}))}
      </div>
      <fieldset class="src-other" aria-describedby=${s?i:l}>
        <legend>Other links <span class="src-count">(${e.other.length} of ${_})</span></legend>
        ${e.other.map((r,o)=>a`<div class="src-other-row" data-testid="src-other-row">
            ${this.input(`links.other.${o}.label`,{label:`Label ${o+1}`,value:r.label,testid:`src-other-label-${o}`,type:"text",placeholder:"Blog",max:40,onInput:n=>this.setOther(o,"label",n)})}
            ${this.input(`links.other.${o}.url`,{label:`Link ${o+1}`,value:r.url,testid:`src-other-url-${o}`,type:"url",placeholder:"https://",onInput:n=>this.setOther(o,"url",n),onBlur:n=>this.blurOtherUrl(o,n),hint:this.needsHttps.has(r.url)?a`<hud-chip tone="warn" class="src-needs" data-testid="src-needs-https">Needs https</hud-chip>`:l})}
            <button type="button" class="btn sm ghost danger src-remove" data-testid="src-other-remove-${o}" aria-label="Remove link ${o+1}${r.label?` (${r.label})`:""}" ?disabled=${this.disabled} @click=${()=>this.removeRow(o)}>
              <sl-icon name="trash3" aria-hidden="true"></sl-icon>Remove
            </button>
          </div>`)}
        <button type="button" class="btn sm" data-testid="src-other-add" aria-describedby=${t?s?i:`${this.uid}-full`:l} ?disabled=${t||this.disabled} @click=${()=>this.addRow()}>
          <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add another link
        </button>
        ${t&&!s?a`<p class="src-hint" id="${this.uid}-full">You can add up to ${_} other links.</p>`:l}
        ${s?a`<div class="field-error" role="alert" id=${i} data-testid="src-other-error">${s.message}</div>`:l}
      </fieldset>
    </div>`}};k([c({attribute:!1})],g.prototype,"value",2);k([c({attribute:!1})],g.prototype,"needsHttps",2);k([c({type:Boolean})],g.prototype,"anchors",2);k([c({type:Boolean})],g.prototype,"disabled",2);k([p()],g.prototype,"errors",2);g=k([R("hud-link-fields")],g);var _e=Object.defineProperty,De=Object.getOwnPropertyDescriptor,m=(e,t,s,i)=>{for(var r=i>1?void 0:i?De(t,s):t,o=e.length-1,n;o>=0;o--)(n=e[o])&&(r=(i?n(t,s,r):n(r))||r);return i&&r&&_e(t,s,r),r};const Re=10*1024*1024,Te=["pdf","docx","txt","md"],Oe=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown",x={one:"Drop one file at a time.",type:"Use a PDF, DOCX, TXT or MD file.",empty:"This file is empty.",size:"This file is larger than 10 MB.",tutorial:"In a tutorial, use the demo resume. Your files are not read or sent."};function Le(e){if(e.length!==1)return e.length?x.one:null;const t=e[0],s=t.name.toLowerCase().split(".").pop()??"";return!t.name.includes(".")||!Te.includes(s)?x.type:t.size<=0?x.empty:t.size>Re?x.size:null}let Pe=0,h=class extends T{constructor(){super(...arguments),this.importDoc=null,this.phase="idle",this.pct=0,this.loaded=0,this.total=0,this.elapsed=0,this.check="",this.error=null,this.dragging=!1,this.removing=!1,this.file=null,this.ctl=null,this.timer=null,this.tutorial=new pe(this,me.active),this.uid=`rd${++Pe}`}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),I(this)}disconnectedCallback(){super.disconnectedCallback(),this.cancel(!1)}willUpdate(e){e.has("importDoc")&&(this.importDoc&&this.phase!=="uploading"&&this.phase!=="reading"&&(this.phase="done"),!this.importDoc&&this.phase==="done"&&(this.phase="idle"))}get busy(){return this.phase==="uploading"||this.phase==="reading"}cancel(e=!0){this.busy&&(this.ctl?.abort(),this.ctl=null,this.stopTimer(),this.phase=this.importDoc?"done":"idle",this.setBusy(!1),b("Upload cancelled"),e&&this.updateComplete.then(()=>this.focusChoose()))}focusChoose(){this.querySelector('[data-testid="resume-choose"], [data-testid="resume-demo"], [data-testid="resume-other"]')?.focus()}setBusy(e){this.dispatchEvent(new CustomEvent("hud-upload-busy",{detail:{busy:e},bubbles:!0,composed:!0}))}stopTimer(){this.timer&&clearInterval(this.timer),this.timer=null}take(e){if(!e||this.busy)return;if(this.tutorial.value){e.length&&(this.check=x.tutorial);return}const t=Le(e);if(this.check=t??"",t){this.updateComplete.then(()=>this.focusChoose());return}this.upload(e[0])}async upload(e){const t=this.importDoc?.import.id??null;this.file=e,this.check="",this.error=null,this.pct=0,this.loaded=0,this.total=e.size,this.elapsed=0,this.phase="uploading",this.setBusy(!0),b("Uploading resume");const s=new AbortController;this.ctl=s,this.updateComplete.then(()=>this.querySelector('[data-testid="resume-cancel"]')?.focus());try{const i=await N.sources.upload(e,{signal:s.signal,onProgress:(n,u,$)=>{this.ctl===s&&(this.pct=n,$&&(this.loaded=u,this.total=$))},onUploaded:()=>{if(this.ctl!==s||this.phase!=="uploading")return;this.pct=100,this.phase="reading",b("Reading your resume");const n=Date.now();this.timer=setInterval(()=>this.elapsed=Math.floor((Date.now()-n)/1e3),1e3)}});if(this.ctl!==s)return;const r=this.contains(document.activeElement);this.importDoc=i,this.phase="done",r&&this.updateComplete.then(()=>this.querySelector('[data-testid="resume-remove"]')?.focus());const o=i.proposals.length;b(o?`Found ${o} ${o===1?"entry":"entries"} to review`:"No entries found to review"),this.dispatchEvent(new CustomEvent("hud-import-ready",{detail:{doc:i},bubbles:!0,composed:!0})),t&&t!==i.import.id&&this.dropPrevious(t)}catch(i){if(this.ctl!==s||U(i))return;this.error=i instanceof Error?i:new Error(String(i)),this.phase="error",b(this.error.message),this.updateComplete.then(()=>this.querySelector('[data-testid="resume-error"]')?.focus())}finally{this.ctl===s&&(this.ctl=null,this.stopTimer(),this.setBusy(!1))}}async useDemo(){await this.upload(new File(["demo"],"demo-resume.pdf",{type:"application/pdf"}))}async dropPrevious(e){try{await N.sources.importDelete(e)}catch{}}retry(){this.file&&this.upload(this.file)}async removeImport(){const e=this.importDoc;if(!(!e||this.removing)){this.removing=!0,this.error=null;try{if(await N.sources.importDelete(e.import.id),this.importDoc!==e)return;this.importDoc=null,this.file=null,this.phase="idle",b("Resume removed"),this.dispatchEvent(new CustomEvent("hud-import-removed",{detail:{id:e.import.id},bubbles:!0,composed:!0})),this.updateComplete.then(()=>this.focusChoose())}catch(t){if(U(t))return;this.error=t instanceof Error?t:new Error(String(t)),b(`Not removed: ${this.error.message}`),this.updateComplete.then(()=>this.querySelector('[data-testid="resume-remove-error"]')?.focusRetry())}finally{this.removing=!1}}}pickNative(){this.removing||this.querySelector('[data-testid="resume-file"]')?.click()}onDrop(e){e.preventDefault(),this.dragging=!1,this.take(e.dataTransfer?.files)}onDrag(e,t){e.preventDefault(),this.busy||(this.dragging=t)}chooser(){return this.tutorial.value?a`<button type="button" class="btn" data-testid="resume-demo" data-tutorial="resume-demo" @click=${()=>{this.useDemo()}}>
        <sl-icon name="person-badge" aria-hidden="true"></sl-icon>Use the demo resume
      </button>`:a`<button type="button" class="btn" data-testid="resume-choose" aria-describedby="${this.uid}-hint" @click=${()=>this.pickNative()}>
      <sl-icon name="arrow-up" aria-hidden="true"></sl-icon>Choose a file
    </button>`}body(){switch(this.phase){case"uploading":case"reading":{const e=this.phase==="reading";return a`<div class="rd-status">
          <progress data-testid="resume-progress" max="100" .value=${e?null:this.pct} aria-label=${e?"Reading the file":"Upload progress"}></progress>
          <p class="rd-text">
            ${e?`Reading your resume on this computer…${this.elapsed>=1?` ${this.elapsed} s`:""}`:`Uploading… ${this.pct}%${this.total?` (${this.loaded>0?B(this.loaded):"0 KB"} of ${B(this.total)})`:""}`}
          </p>
          <button type="button" class="btn sm" data-testid="resume-cancel" @click=${()=>this.cancel()}>Cancel</button>
        </div>`}case"done":{const e=this.importDoc?.import;return e?a`<div class="rd-file" data-testid="resume-chip">
          <sl-icon name="file-earmark-text" class="icon-md" aria-hidden="true"></sl-icon>
          <span class="rd-name" title=${e.file_name}>${e.file_name}</span>
          <hud-chip>${e.kind.toUpperCase()}</hud-chip>
          <span class="rd-meta">${B(e.size)}</span>
          <span class="rd-actions">
            ${this.tutorial.value?l:a`<button type="button" class="btn sm" data-testid="resume-replace" aria-disabled=${this.removing?"true":"false"} @click=${()=>this.pickNative()}>Replace</button>`}
            <button type="button" class="btn sm ghost danger" data-testid="resume-remove" aria-busy=${this.removing?"true":"false"} aria-disabled=${this.removing?"true":"false"} aria-label="Remove ${e.file_name}" @click=${()=>{this.removeImport()}}>
              ${this.removing?a`<span class="spin" aria-hidden="true"></span>Removing…`:a`<sl-icon name="trash3" aria-hidden="true"></sl-icon>Remove`}
            </button>
          </span>
        </div>
          ${this.error?a`<hud-error variant="banner" no-dismiss data-testid="resume-remove-error" heading="Not removed" message=${this.error.message} @hud-retry=${()=>{this.removeImport()}}></hud-error>`:l}`:l}case"error":return a`<hud-error
            variant="banner"
            no-dismiss
            data-testid="resume-error"
            retry-testid="resume-retry"
            heading="The resume wasn't read"
            message=${this.error?.message??""}
            @hud-retry=${()=>this.retry()}
          ></hud-error>
          ${this.tutorial.value?this.chooser():a`<button type="button" class="btn sm" data-testid="resume-other" @click=${()=>this.pickNative()}>Choose another file</button>`}`;default:return l}}render(){const e=this.phase==="idle";return a`<div class="rd" role="group" aria-labelledby="${this.uid}-label" aria-describedby="${this.uid}-hint" aria-busy=${this.busy?"true":"false"}>
      <h3 class="rd-label wiz-section-title" id="${this.uid}-label">Resume file</h3>
      <p class="rd-hint" id="${this.uid}-hint">PDF, DOCX, TXT or MD, up to 10 MB. It stays on this computer.</p>
      <input
        class="sr-only"
        type="file"
        tabindex="-1"
        aria-hidden="true"
        data-testid="resume-file"
        accept=${Oe}
        @change=${t=>{const s=t.target;this.take(s.files),s.value=""}}
      />
      <div
        class="rd-zone ${this.dragging?"dragging":""} ${this.phase==="done"?"has-file":""}"
        data-testid="resume-drop"
        data-tutorial="resume-drop"
        @dragenter=${t=>this.onDrag(t,!0)}
        @dragover=${t=>this.onDrag(t,!0)}
        @dragleave=${t=>this.onDrag(t,!1)}
        @drop=${t=>this.onDrop(t)}
      >
        ${this.dragging?a`<p class="rd-drop-text">Drop to upload</p>`:e?a`<sl-icon name="file-earmark-text" class="rd-icon" aria-hidden="true"></sl-icon>
                ${this.chooser()}
                <p class="rd-or">${this.tutorial.value?"Your own files are not used in a tutorial.":"or drop it here"}</p>`:l}
        ${this.body()}
      </div>
      ${this.check?a`<div class="field-error" role="alert" data-testid="resume-check">${this.check}</div>`:l}
    </div>`}};m([c({attribute:!1})],h.prototype,"importDoc",2);m([p()],h.prototype,"phase",2);m([p()],h.prototype,"pct",2);m([p()],h.prototype,"loaded",2);m([p()],h.prototype,"total",2);m([p()],h.prototype,"elapsed",2);m([p()],h.prototype,"check",2);m([p()],h.prototype,"error",2);m([p()],h.prototype,"dragging",2);m([p()],h.prototype,"removing",2);h=m([R("hud-resume-drop")],h);const Ae={signing_in:"Signing in…",checking_send:"Checking sending…"},Ne=e=>e==="signing_in"||e==="checking_send";function Be(e){return t=>{const s=t;s&&s.done===void 0&&Ne(s.step)&&e(s.step)}}function Ie(e){const t=e;if(!t||t.done!==!0||typeof t.ok!="boolean")throw new Error("The Gmail test stopped before it finished. Try again.");const{done:s,...i}=t;return i}async function Me(e,t={}){const s=await fe("POST","/api/mail/test",e,Be(t.onStep??(()=>{})),t);return Ie(s)}function je(e,t=Date.now()){return e?e.ok?`Last test passed ${H(e.at_ms,t)}.`:`Last test failed ${H(e.at_ms,t)}: ${e.message??""}`.trimEnd():""}function Fe(e,t){return e?t&&t.at_ms>e.at_ms?t:e:t??null}export{Ae as M,je as l,Fe as n,Me as t};
