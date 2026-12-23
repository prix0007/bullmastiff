import{e as a,A as d,R as Xe,Q as L,U as Ue,q as A,n as j,r as h,i as Q,c as f,b as v,D as E,t as F,w as be,g as _,V as C,W as et,X as tt,Y as P,Z as st,O as W,$ as je,a0 as it,a1 as b,d as D,a2 as rt,a3 as at,a4 as nt,a5 as xe,a6 as Se,a7 as ot,a8 as X,a9 as ee,aa as _e,ab as Ce,ac as lt,ad as dt}from"./app.js";import{i as G,p as ht}from"./href.js";import{S as Qe}from"./stage-element.js";import{B as me,b as We}from"./busy-controller.js";import{s as ct,d as ut,i as Re,p as pt,a as ft,b as bt,c as mt,e as gt,n as vt,A as yt}from"./index-model.js";import"./hud-ai-needed.js";import"./hud-busy-button.js";import"./hud-browser-permission.js";const wt=()=>({results:[],stage3:[],dismissed:[],places:new Map});function kt(e,t){const s=e.results.findIndex(n=>n.id===t.id),i=e.stage3.findIndex(n=>n.id===t.id),r=new Map(e.places);return s>=0&&r.set(t.id,{iRes:s,iStage:i}),{results:e.results.filter(n=>n.id!==t.id),stage3:e.stage3.filter(n=>n.id!==t.id),dismissed:e.dismissed.some(n=>n.id===t.id)?e.dismissed:[...e.dismissed,t],places:r}}function te(e,t){const s=e.dismissed.filter(o=>o.id!==t.id);if(e.results.some(o=>o.id===t.id))return{...e,dismissed:s};const i=e.places.get(t.id),r=(o,l)=>{const p=l!=null&&l>=0?Math.min(l,o.length):(()=>{const y=o.findIndex(m=>(m.fit??0)<(t.fit??0));return y<0?o.length:y})();return[...o.slice(0,p),t,...o.slice(p)]},n=new Map(e.places);return n.delete(t.id),{results:r(e.results,i?.iRes),stage3:r(e.stage3,i?.iStage),dismissed:s,places:n}}function Ee(e,t,s){const i=new Map(e.map(p=>[p.id,p])),r=new Map((s.reranked??[]).map(p=>[p.id,p])),n=new Set(t.map(p=>p.id)),o=(s.order??[]).filter(p=>!n.has(p)),l=[];for(const p of o){const y=i.get(p),m=r.get(p);if(!y||!m)return null;l.push({...y,rerank:{reason:m.reason,from:m.from,to:m.to}})}return l.length?[...l,...e.filter(p=>!r.has(p.id))]:null}const Ke={remote:"remote",location:"location",seniority:"seniority",title_word:"title word",company:"company",salary:"salary",eligibility:"where you can work",posted:"posted",salary_missing:"salary not stated",work_mode:"work mode",employment_type:"employment type",visa:"visa sponsorship",must_have:"must mention",excluded_keyword:"excluded word",source:"source"},$t=e=>Object.entries(e??{}).map(([t,s])=>`${Ke[t]??t} ${s}`).join(" · ");function Oe(e,t=Date.now()){if(!e)return"";const s=new Date(e.length===10?`${e}T00:00:00Z`:e);if(Number.isNaN(s.getTime()))return"";const i=Math.floor((t-s.getTime())/864e5);return i<=0?"today":i===1?"1 day ago":i<60?`${i} days ago`:s.toISOString().slice(0,10)}const le=e=>`${e.company} ${e.title}`.replace(/\s+/g," ").trim().slice(0,120);function jt(e){return(e.description??"").trim().length>=80?{jd:e.description??"",job:le(e),source_url:e.url??null,source_title:e.title,source_company:e.company}:{url:e.url??"",job:""}}function qe(e,t){if(!e)return"";const s=t.get(e);return s?`via ${s}`:e}const se=(e,t,s=`${t}s`)=>`${e} ${e===1?t:s}`;function xt(e,t){const s=e.errors??[],i=e.waiting??[],r=(e.searched??[]).length-s.length,n=[e.mode==="index"?`${se(e.results.length,"listing")} from your job index`:`${se(e.results.length,"listing")} from ${se(r,"source")}`];s.length&&n.push(`unavailable: ${s.map(o=>t.get(o.source)??o.source).join(", ")}`);for(const o of i){const l=/try again in (\d+) s/.exec(o.error??"");n.push(`${t.get(o.source)??o.source}: rate limit reached, try again${l?` in ${l[1]} s`:" in a minute"}`)}return(e.watchlist_invalid??[]).length&&n.push(`watchlist lines ignored: ${(e.watchlist_invalid??[]).length}`),(e.filtered??[]).length&&n.push(`${(e.filtered??[]).length} hidden by your preferences`),(e.dismissed??[]).length&&n.push(`${(e.dismissed??[]).length} dismissed`),n.join(" · ")}function St(e,t){const s=[...e];return t==="date"&&s.sort((i,r)=>String(r.posted??"").localeCompare(String(i.posted??""))),s}const _t=e=>e>=70?"ok":e<40?"bad":"neutral",de=e=>`${Math.round((Number(e)||0)*100)}%`;function Ct(e){const t=e.features.slice(0,3).map(s=>s.label).join(", ");return e.ranking==="learned"?`Score ${Math.round(e.score)} of 100: the learned model's estimate that you'd want this listing. It leans most on ${t}. Text similarity to your profile: ${de(e.semantic)}.`:`Score ${Math.round(e.score)} of 100. Most of it comes from ${t}. Text similarity to your profile: ${de(e.semantic)}.`}function Rt(e,t){const s=Number(e.points)||0;return t?`${s>=0?"+":"−"}${Math.abs(s).toFixed(2)}`:`+${s.toFixed(1)} pts`}const K=45e3,Et=2e4,Ye=(e,t)=>e.map(s=>t.get(s.source)??s.source).join(", ");function Ot(e,t){const s=e.errors??[];return e.results.length||!s.length||(e.searched??[]).length>s.length?null:`Couldn't reach any job source (${Ye(s,t)}). Check your internet connection, then retry.`}function qt(e,t){return e.length?`No listings matched, but ${Ye(e,t)} could not be searched. Retry, or try fewer or broader words.`:"No listings matched. Try fewer or broader words."}const Y=(e,t)=>e.map(s=>a`<hud-chip tone=${t}>${s}</hud-chip>`);function Dt(e,t,s,i){const r=e.explanation;if(!r||!Array.isArray(r.features))return null;const n=r.ranking==="learned",o=e.rerank,l=r.gaps??[],p=r.missing??[],y=a`<button type="button" class="btn sm ghost info" data-testid="job-why-toggle" data-tutorial="job-why-toggle" aria-expanded=${t?"true":"false"} aria-controls=${s} @click=${i}>
    Why this ranks<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
  </button>`,m=a`<div class="why" id=${s} role="region" aria-label="Why ${e.title} ranks here" data-testid="job-why" data-tutorial-result ?hidden=${!t}>
    <p class="why-sum">${Ct(r)}</p>
    ${n?a`<div class="why-group" data-testid="why-learned">
          <span class="why-h">Learned from your feedback</span>
          <span>Each number is the learned weight × the value; a minus pulls the listing down. Only these 8 signals are used.</span>
        </div>`:d}
    ${o?a`<div class="why-group" data-testid="why-rerank">
          <span class="why-h">Reranked by Claude</span>
          <span>${o.reason} (${o.from===o.to?`kept at #${o.to}`:`was #${o.from}, now #${o.to}`}; checked for invented facts, score unchanged)</span>
        </div>`:d}
    <ul class="why-features" data-testid="why-features" aria-label=${n?"Ranking features, largest learned weight × value first":"Ranking features, largest share first"}>
      ${r.features.map(g=>a`<li>
          <span class="why-label">${g.label}</span>
          <span class="why-bar" aria-hidden="true"><span ${Xe(Math.round((Number(g.value)||0)*100))}></span></span>
          <span class="why-val">${de(g.value)}</span>
          <span class="why-pts">${Rt(g,n)}</span>
        </li>`)}
    </ul>
    <div class="why-group" data-testid="why-matched">
      <span class="why-h">You match</span>
      ${(r.matched??[]).length?Y(r.matched??[],"ok"):a`<span class="why-none">None of your profile skills are named</span>`}
    </div>
    <div class="why-group" data-testid="why-gaps">
      <span class="why-h">Gaps (not added to your resume)</span>
      ${l.length?a`<span class="sr">Required: </span>${Y(l,"bad")}`:a`<span class="why-none">No required skill missing</span>`}
      ${p.length?a`<div class="why-also" data-testid="why-also"><span class="why-also-h">Also named (not required)</span>${Y(p,"neutral")}</div>`:d}
    </div>
    ${(r.penalties??[]).length?a`<div class="why-group" data-testid="why-penalties"><span class="why-h">Pulled down by</span>${Y(r.penalties??[],"warn")}</div>`:d}
  </div>`;return{toggle:y,panel:m}}const Pt=400,J={posted:"Posted",salary:"Salary",salary_missing:"Only with salary",work_mode:"Work mode",employment_type:"Employment type",seniority:"Seniority",visa:"Visa sponsorship",must_have:"Must mention",excluded_keyword:"Excludes",source:"Sources",eligibility:"Where you can work",remote:"Remote",location:"Location",title_word:"Title words",company:"Companies"},he={any:"Any time","24h":"Past 24 hours","3d":"Past 3 days","7d":"Past week","30d":"Past month"},ce={remote:"Remote",hybrid:"Hybrid",onsite:"On-site"},ue={full_time:"Full-time",contract:"Contract",part_time:"Part-time",internship:"Internship"},ie=e=>e.charAt(0).toLowerCase()+e.slice(1),De=e=>e.length<=1?e[0]??"":`${e.slice(0,-1).join(", ")} or ${e[e.length-1]}`;function Tt(e,t){const s=e??{},i=(r,n)=>t[r]!==void 0?t[r]:s[r]??n;return{posted_within:i("posted_within","any"),salary_floor:i("salary_floor",null),salary_required:!!i("salary_required",!1),work_modes:i("work_modes",[]),employment_types:i("employment_types",[]),seniority_min:i("seniority_min",null),seniority_max:i("seniority_max",null),visa_sponsorship:!!i("visa_sponsorship",!1),must_have_keywords:i("must_have_keywords",[]),exclude_keywords:i("exclude_keywords",[]),sources:i("sources",[]),hide_ineligible:i("hide_ineligible",!0),work_regions:s.work_regions??[]}}function It(e,t,s){switch(e){case"posted":return ie(he[t.posted_within]??t.posted_within);case"salary":return t.salary_floor?`at least ${Number(t.salary_floor.amount).toLocaleString("en-US")} ${t.salary_floor.currency}`:"";case"work_mode":return De(t.work_modes.map(i=>ie(ce[i]??i)));case"employment_type":return De(t.employment_types.map(i=>ie(ue[i]??i)));case"seniority":{const[i,r]=[t.seniority_min,t.seniority_max];return i&&r?`${i} to ${r}`:i?`${i} or above`:r?`up to ${r}`:""}case"must_have":return t.must_have_keywords.join(", ");case"excluded_keyword":return t.exclude_keywords.join(", ");case"source":return t.sources.length?`${t.sources.length} chosen`:"";case"eligibility":return t.work_regions.map(s).join(", ");default:return""}}function Mt(e,t,s,i=r=>r){const r=Tt(t,s);return e.map(n=>{const o=J[n.kind]??n.kind,l=It(n.kind,r,i),p=l?`${o}: ${l}`:o;return{kind:n.kind,origin:n.origin,hidden:n.hidden,label:p,text:n.hidden?`${p} · ${n.hidden} hidden`:p,removable:I(n.kind)!==null}})}function I(e){switch(e){case"posted":return{posted_within:"any"};case"salary":return{salary_floor:null};case"salary_missing":return{salary_required:!1};case"work_mode":return{work_modes:[]};case"employment_type":return{employment_types:[]};case"seniority":return{seniority_min:null,seniority_max:null};case"visa":return{visa_sponsorship:!1};case"must_have":return{must_have_keywords:[]};case"excluded_keyword":return{exclude_keywords:[]};case"source":return{sources:[]};case"eligibility":return{hide_ineligible:!1};default:return null}}function Lt(e,t){return{...e,...I(t)??{}}}function At(e,t){let s={};for(const i of Object.keys(e)){const r=Ft[i];r&&(s={...s,...I(r)??{}})}for(const i of t)s={...s,...I(i.kind)??{}};return s}const Ft={posted_within:"posted",salary_floor:"salary",salary_required:"salary_missing",work_modes:"work_mode",employment_types:"employment_type",seniority_min:"seniority",seniority_max:"seniority",visa_sponsorship:"visa",must_have_keywords:"must_have",exclude_keywords:"excluded_keyword",sources:"source",hide_ineligible:"eligibility"};function Ge(e,t){const s=I(t);return s?Object.keys(s).some(i=>{const r=e[i];return r==null||r===!1||r==="any"?!1:!(Array.isArray(r)&&r.length===0)}):!1}function Bt(e,t){const s=J[e]??e;return t==="preferences"?`${s} · Removed for this search · Edit preferences to remove it for good`:`${s} filter removed`}function Nt(e,t){return`${t} hidden by ${J[e]??e}`}function Pe(e){return e.hidden?`${e.shown} shown · ${e.hidden} hidden by your filters`:`${e.shown} shown`}function T(e){return e?.startsWith("filters.")?e.slice(8):null}const Ht={posted_within:"jobs-filter-posted",salary_floor:"jobs-filter-salary",salary_required:"jobs-filter-salary-required",work_modes:"jobs-filter-workmode",employment_types:"jobs-filter-employment",seniority_min:"jobs-filter-seniority-min",seniority_max:"jobs-filter-seniority-max",visa_sponsorship:"jobs-filter-visa",must_have_keywords:"jobs-filter-must",exclude_keywords:"jobs-filter-exclude",sources:"jobs-filter-sources",hide_ineligible:"jobs-filters"};function zt(e){return Ht[e.split(".")[0]??""]??"jobs-filters"}const Ut=new Set(["employment_types","seniority_min","seniority_max","visa_sponsorship","must_have_keywords","exclude_keywords","sources"]);function Qt(e,t){const s={...e};for(const[i,r]of Object.entries(t))r!==void 0&&(s[i]=Array.isArray(r)?[...r]:r);return s}class Wt{constructor(t){this.ms=t,this.timer=null,this.fn=null}get pending(){return this.timer!==null}schedule(t){this.fn=t,this.timer&&clearTimeout(this.timer),this.timer=setTimeout(()=>this.flush(),this.ms)}flush(){const t=this.fn;this.cancel(),t?.()}cancel(){this.timer&&clearTimeout(this.timer),this.timer=null,this.fn=null}}function Kt(e,t){return Object.entries(t).filter(([,s])=>s>0).map(([s,i])=>({kind:s,label:J[s]??s,hidden:i,alone:e.filter(r=>r.reasons.length>0&&r.reasons.every(n=>n.filter===s)).length,off:I(s)})).sort((s,i)=>i.hidden-s.hidden||s.label.localeCompare(i.label))}function Yt(e){return e===1?"The 1 listing was hidden by your filters.":`All ${e} listings were hidden by your filters.`}const pe=(e,t,s=`${t}s`)=>`${e} ${e===1?t:s}`;function Je(e,t){const s=e.cached+e.to_send,i=[e.cached?`${e.cached} saved`:"",e.to_send?`${e.to_send} new`:""].filter(Boolean).join(", ");return`Found ${t} · ranking the top ${s}${i?` (${i})`:""}`}function Gt(e){return e.to_send>0?`Asking Claude about ${pe(e.to_send,"listing")}…`:`Using ${pe(e.cached,"saved ranking")}`}function Jt(e,t){return t<=0?1:Math.min(1,Math.max(0,e/t))}const Te=e=>`up to ${Math.round(e/1e3)} s`,fe=e=>`Claude took longer than ${Math.round(e/1e3)} s, so results are in match-score order.`,Ie=e=>e.timeout_ms+2e3,ge=e=>`Daily Claude ranking limit reached (${e?`${e.used} of ${e.cap}`:"the daily limit"}, resets 00:00 UTC); showing the match-score order.`;function Vt(e,t){switch(e){case"timed_out":return fe(2e4);case"cap_reached":return ge(t.usage);case"unavailable":return"Claude isn’t connected; showing the match-score order.";default:return`Claude’s ranking couldn’t be used (${t.message||e}); showing the match-score order.`}}const Zt=e=>e==="cap_reached"?"limit":e==="unavailable"?"connect":"retry";function re(e){return!e.fallback&&(e.status==="applied"||e.status==="cached")?{kind:"applied"}:{kind:"fallback",notice:e.status==="cap_reached"&&!e.notice?ge(e.usage):e.notice||Vt(e.status,e),action:Zt(e.status),status:e.status}}function Xt(e){return e.skipped!=="cap_reached"?null:{kind:"fallback",notice:ge(e.usage),action:"limit",status:"cap_reached"}}function Me(){return{note:"Showing the match-score order.",action:"Rank with Claude"}}const es=e=>`${pe(e,"new listing")} not ranked by Claude`,Le=e=>`Rank ${e} more with Claude`;function Ve(e){if(!e.some(r=>r.rerank))return[...e];const t=new Array(e.length).fill(void 0),s=[];for(let r=0;r<e.length;r++){const n=e[r],o=n.rerank?n.rerank.from-1:r;if(!Number.isInteger(o)||o<0||o>=e.length||t[o]!==void 0)return[...e];n.rerank?t[o]=n:s.push(n)}let i=0;for(let r=0;r<t.length;r++)t[r]===void 0&&(t[r]=s[i++]);return t.some(r=>r===void 0)?[...e]:t}function ts(e,t){return(e??[]).map(s=>({label:t.get(s.source)??s.source,url:G(s.url)?s.url:null}))}function ss(e){return{quote:`The listing says: ${e.evidence.length?e.evidence.map(s=>`“${s}”`).join(" · "):"“(no wording kept)”"}`,note:"Kept because the wording is unclear. Check that you can apply from where you work."}}function is(e,t,s){const i=new Set([...e.results,...e.stage3,...e.dismissed].map(l=>l.id)),r=s.results.filter(l=>!i.has(l.id)),n=new Set(t.map(l=>l.listing.id)),o=s.filtered.filter(l=>!n.has(l.listing.id));return{rs:{...e,results:[...e.results,...r],stage3:[...e.stage3,...Ve(r).map(Ze)]},filtered:[...t,...o],added:r}}function Ae(e){return Ve(e).map(Ze)}function Ze(e){if(!e.rerank)return e;const{rerank:t,...s}=e;return s}function Fe(e){if(!e)return[];const t=[];for(const s of e.groups)s.any.length>1?t.push(`Either: ${s.any.map(i=>i.phrase?`“${i.text}”`:i.text).join(" or ")}`):s.any[0]?.phrase&&t.push(`Exact phrase: “${s.any[0].text}”`);return e.excluded.length&&t.push(`Excluding: ${e.excluded.join(", ")}`),[...t,...e.notes]}function rs(e){return e.shows===null||e.shows===void 0||e.kind==="spelling"?e.label:`${e.label} · shows ${e.shows}`}function as(e,t,s){return!t||(t.work_regions??[]).length||s.length?!1:e.some(i=>i.eligibility?.verdict==="check")}function ns(e,t,s){if(!e||!t||!e.codes.length||!e.place)return"";const i=e.basis==="profile_location"?"your profile location":e.basis==="recent_role"?"your most recent role’s location":"";return i?`Showing jobs you can apply to from ${e.codes.map(s).join(", ")} (from ${i}, ${e.place}).`:""}var os=Object.defineProperty,ls=Object.getOwnPropertyDescriptor,x=(e,t,s,i)=>{for(var r=i>1?void 0:i?ls(t,s):t,n=e.length-1,o;n>=0;n--)(o=e[n])&&(r=(i?o(t,s,r):o(r))||r);return i&&r&&os(t,s,r),r};const ae="any",ds=e=>e.charAt(0).toUpperCase()+e.slice(1);let k=class extends Q{constructor(){super(...arguments),this.filters={},this.active=[],this.prefs=null,this.options=null,this.busy=!1,this.error=null,this.regionLabel=e=>e,this.moreOpen=!1,this.gone=new Set,this.note=null,this.savedNote="",this.salaryError="",this.saving=new me(this,"Save as my preferences")}willUpdate(e){if(e.has("active")&&(this.gone=new Set),e.has("error")&&this.error){const t=T(this.error.field)??this.error.field;Ut.has(t.split(".")[0]??"")&&(this.moreOpen=!0)}}updated(e){e.has("error")&&this.error&&this.focusControl(zt(T(this.error.field)??this.error.field))}async focusControl(e){await this.updateComplete;const t=this.renderRoot.querySelector(`[data-testid="${e}"]`);(t?.matches("div")?t.querySelector("input, sl-select"):t)?.focus()}focusFirst(){return this.focusControl("jobs-filter-posted")}val(e){return this.filters[e]!==void 0?this.filters[e]:this.prefs?.[e]}list(e){return(this.val(e)??[]).slice()}emit(e){this.savedNote="",this.dispatchEvent(new CustomEvent("filters-change",{detail:e,bubbles:!0,composed:!0}))}set(e,t){this.note=null,this.emit({filters:{...this.filters,...e},cause:"set",kind:t})}async removeAt(e,t){this.gone=new Set(this.gone).add(e.kind),this.note={text:Bt(e.kind,e.origin),prefs:e.origin==="preferences"},this.emit({filters:Lt(this.filters,e.kind),cause:"remove",kind:e.kind,origin:e.origin}),f(this.note.text),await this.updateComplete;const s=[...this.renderRoot.querySelectorAll('[data-testid="jobs-chip-remove"]')],i=s[t]??s[t-1];i?i.focus():await this.focusFirst()}async clear(){this.gone=new Set(this.chips().map(e=>e.kind)),this.note=null,this.emit({filters:At(this.filters,this.active),cause:"clear"}),f("Every filter is off for this search"),await this.focusFirst()}salary(){const e=this.renderRoot.querySelector('[data-testid="jobs-filter-salary"]'),t=this.renderRoot.querySelector('[data-testid="jobs-filter-salary-currency"]')?.value||this.options?.currencies[0]||"USD",s=(e?.value??"").trim();if(s&&!(/^\d+$/.test(s)&&Number(s)>=1&&Number(s)<=1e9)){this.salaryError="Enter a yearly amount in whole units, or leave it empty.";return}this.salaryError="";const i=this.val("salary_floor"),r=s?{amount:Number(s),currency:t}:null;JSON.stringify(r)!==JSON.stringify(i??null)&&this.set({salary_floor:r},"salary")}keyword(e,t){const s=t.value.replace(/,/g," ").split(/\s+/).filter(Boolean).join(" ").slice(0,40);if(!s)return;const i=this.list(e);if(t.value="",i.some(r=>r.toLowerCase()===s.toLowerCase())){f(`${s} is already in the list`);return}this.set({[e]:[...i,s]},e==="must_have_keywords"?"must_have":"excluded_keyword"),f(`Added ${s}`)}async saveAsPrefs(){const e=this.prefs;if(!e)return;const t=Qt(e,this.filters),s=await this.saving.run(i=>v.preferences.save(t,{signal:i}));s&&(this.savedNote="Saved as your preferences",f(this.savedNote),this.dispatchEvent(new CustomEvent("prefs-saved",{detail:{preferences:s.preferences},bubbles:!0,composed:!0})))}chips(){return Mt(this.active,this.prefs,this.filters,this.regionLabel).filter(e=>!this.gone.has(e.kind)&&!(this.filters&&hs(this.filters,e.kind)))}err(e){const t=this.error;return!t||(T(t.field)??t.field).split(".")[0]!==e?d:a`<p class="field-error" role="alert" data-testid="jobs-filter-error" id="jobs-filter-error"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>${t.message}</p>`}describedBy(e){return this.invalid(e)==="true"?"jobs-filter-error":d}invalid(...e){const t=this.error;return t&&e.includes((T(t.field)??t.field).split(".")[0]??"")?"true":"false"}kwField(e,t,s,i){const r=this.list(e),n=`${t}-input`;return a`<div class="kw ctl" data-testid=${t}>
      <label class="field-label" for=${n}>${s}</label>
      <ul aria-label=${s} ?hidden=${!r.length}>
        ${r.map(o=>a`<li><hud-chip
              >${o}<button
                type="button"
                class="btn ghost sm icon-only chip-x"
                aria-label="Remove ${o}"
                @click=${()=>this.set({[e]:r.filter(l=>l!==o)},e==="must_have_keywords"?"must_have":"excluded_keyword")}
              ><sl-icon name="x-lg" aria-hidden="true"></sl-icon></button></hud-chip
            ></li>`)}
      </ul>
      <input
        id=${n}
        maxlength="40"
        placeholder=${i}
        aria-invalid=${this.invalid(e)}
        aria-describedby=${this.invalid(e)==="true"?`${n}-help jobs-filter-error`:`${n}-help`}
        @keydown=${o=>{(o.key==="Enter"||o.key===",")&&(o.preventDefault(),this.keyword(e,o.target))}}
        @blur=${o=>this.keyword(e,o.target)}
      />
      <span class="sr" id="${n}-help">Enter adds a word.</span>
      ${this.err(e)}
    </div>`}renderMore(){const e=this.options,t=e?.levels??[],s=i=>this.val(i)??ae;return a`<div class="more" id="jobs-filters-more-panel" ?hidden=${!this.moreOpen}>
      <div class="ctl multi">
        <sl-select label="Employment type" size="small" hoist multiple max-options-visible="2" placeholder="Any type" data-testid="jobs-filter-employment" aria-invalid=${this.invalid("employment_types")} aria-describedby=${this.describedBy("employment_types")}
          .value=${E(this.list("employment_types"))}
          @sl-change=${i=>this.set({employment_types:[...i.target.value??[]]},"employment_type")}>
          ${(e?.employment_types??Object.keys(ue)).map(i=>a`<sl-option value=${i}>${ue[i]??i}</sl-option>`)}
        </sl-select>
        ${this.err("employment_types")}
      </div>
      ${["seniority_min","seniority_max"].map(i=>a`<div class="ctl level">
          <sl-select label=${i==="seniority_min"?"Seniority from":"Seniority to"} size="small" hoist data-testid=${i==="seniority_min"?"jobs-filter-seniority-min":"jobs-filter-seniority-max"} aria-invalid=${this.invalid(i)} aria-describedby=${this.describedBy(i)}
            .value=${E(s(i))}
            @sl-change=${r=>{const n=r.target.value;this.set({[i]:n&&n!==ae?n:null},"seniority")}}>
            <sl-option value=${ae}>Any</sl-option>
            ${t.map(r=>a`<sl-option value=${r}>${ds(r)}</sl-option>`)}
          </sl-select>
          ${this.err(i)}
        </div>`)}
      <span class="switch-tip"><sl-switch class="switch" size="small" data-testid="jobs-filter-visa" aria-invalid=${this.invalid("visa_sponsorship")} aria-describedby=${this.describedBy("visa_sponsorship")} .checked=${E(!!this.val("visa_sponsorship"))} @sl-change=${i=>this.set({visa_sponsorship:i.target.checked},"visa")}>I need visa sponsorship</sl-switch><hud-info-tip
        label="About visa sponsorship"
        text="Only for jobs that need you to move: on site elsewhere, or remote only in other countries. Such a job is hidden when it says it doesn't sponsor; one that doesn't mention it stays, with a note, ranked a little lower."
      ></hud-info-tip></span>
      ${this.err("visa_sponsorship")}
      ${this.kwField("must_have_keywords","jobs-filter-must","Must mention","e.g. typescript")} ${this.kwField("exclude_keywords","jobs-filter-exclude","Exclude listings that mention","e.g. php")}
      <div class="ctl multi">
        <sl-select label="Sources" size="small" hoist multiple max-options-visible="1" placeholder="Every source" data-testid="jobs-filter-sources" aria-invalid=${this.invalid("sources")} aria-describedby=${this.describedBy("sources")}
          .value=${E(this.list("sources"))}
          @sl-change=${i=>this.set({sources:[...i.target.value??[]]},"source")}>
          ${(e?.sources??[]).map(i=>a`<sl-option value=${i.id}>${i.label}</sl-option>`)}
        </sl-select>
        ${this.err("sources")}
      </div>
      <div class="save-row">
        ${We(this.saving,{testid:"jobs-filter-save-prefs",label:"Save as my preferences",busyLabel:"Saving…",size:"sm",icon:"bookmark",disabled:!this.prefs,title:this.prefs?void 0:"Your preferences are still loading",onRun:()=>this.saveAsPrefs()})}
        ${this.savedNote?a`<span class="saved-note"><sl-icon name="check2" aria-hidden="true"></sl-icon> ${this.savedNote}</span>`:d}
      </div>
    </div>`}renderChips(){const e=this.chips();return!e.length&&!this.note?a`<div class="chips" data-testid="jobs-chips" hidden></div>`:a`<div class="chips" data-testid="jobs-chips" role="group" aria-label="Active filters">
      ${e.map((t,s)=>a`<span data-testid="jobs-chip-${t.kind}" data-origin=${t.origin}
          ><hud-chip tone=${t.hidden?"warn":"neutral"}
            >${t.text}${t.origin==="preferences"?a`<span class="sr"> (your preferences)</span>`:d}${t.removable?a`<button type="button" class="btn ghost sm icon-only chip-x" data-testid="jobs-chip-remove" data-tutorial="jobs-chip-remove-${t.kind}" aria-label="Remove filter ${t.label}" title="Remove for this search" @click=${()=>{this.removeAt(t,s)}}>
                  <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
                </button>`:d}</hud-chip
          ></span>`)}
      ${e.some(t=>t.removable)?a`<button type="button" class="btn ghost sm" data-testid="jobs-chips-clear" data-tutorial="jobs-chips-clear" @click=${()=>{this.clear()}}>Clear all</button>`:d}
      ${this.note?a`<p class="note" data-testid="jobs-chips-note">
            ${this.note.text.replace(/ · Edit preferences to remove it for good$/,"")}${this.note.prefs?a` · <button type="button" class="link-btn" aria-haspopup="dialog" @click=${t=>t.currentTarget.dispatchEvent(new CustomEvent("edit-prefs",{bubbles:!0,composed:!0}))}>Edit preferences</button> to remove it for good`:d}
          </p>`:d}
    </div>`}render(){const e=this.options,t=this.val("salary_floor"),s=["employment_type","seniority","visa","must_have","excluded_keyword","source"].filter(i=>this.active.some(r=>r.kind===i)||Ge(this.filters,i)).length;return a`<section class="filters" data-testid="jobs-filters" data-tutorial="jobs-filters" aria-label="Filters" aria-busy=${this.busy?"true":"false"}>
      <div class="bar" role="group" aria-label="Quick filters">
        <div class="ctl posted">
          <sl-select label="Posted" size="small" hoist data-testid="jobs-filter-posted" data-tutorial="jobs-filter-posted" aria-invalid=${this.invalid("posted_within")} aria-describedby=${this.describedBy("posted_within")}
            .value=${E(String(this.val("posted_within")??"any"))}
            @sl-change=${i=>this.set({posted_within:i.target.value},"posted")}>
            ${(e?.posted_within??Object.keys(he)).map(i=>a`<sl-option value=${i}>${he[i]??i}</sl-option>`)}
          </sl-select>
          ${this.err("posted_within")}
        </div>
        <div class="ctl multi">
          <sl-select label="Work mode" size="small" hoist multiple max-options-visible="2" placeholder="Any work mode" data-testid="jobs-filter-workmode" aria-invalid=${this.invalid("work_modes")} aria-describedby=${this.describedBy("work_modes")}
            .value=${E(this.list("work_modes"))}
            @sl-change=${i=>this.set({work_modes:[...i.target.value??[]]},"work_mode")}>
            ${(e?.work_modes??Object.keys(ce)).map(i=>a`<sl-option value=${i}>${ce[i]??i}</sl-option>`)}
          </sl-select>
          ${this.err("work_modes")}
        </div>
        <div class="ctl">
          <label class="field-label" for="jf-salary">Salary at least <span class="sr">(per year)</span></label>
          <div class="joined">
            <input
              id="jf-salary"
              data-testid="jobs-filter-salary"
              type="number"
              inputmode="numeric"
              min="1"
              step="1000"
              placeholder="Per year"
              aria-invalid=${this.salaryError?"true":this.invalid("salary_floor")}
              aria-describedby=${this.salaryError?"jf-salary-error":d}
              .value=${E(t?String(t.amount):"")}
              @change=${()=>this.salary()}
              @keydown=${i=>{i.key==="Enter"&&(i.preventDefault(),this.salary())}}
            />
            <sl-select size="small" hoist label="Currency" data-testid="jobs-filter-salary-currency" .value=${E(t?.currency??e?.currencies[0]??"USD")} @sl-change=${()=>this.salary()}>
              ${(e?.currencies??["USD"]).map(i=>a`<sl-option value=${i}>${i}</sl-option>`)}
            </sl-select>
          </div>
          ${this.salaryError?a`<p class="field-error" role="alert" id="jf-salary-error">${this.salaryError}</p>`:this.err("salary_floor")}
        </div>
        <sl-switch class="switch" size="small" data-testid="jobs-filter-salary-required" .checked=${E(!!this.val("salary_required"))} @sl-change=${i=>this.set({salary_required:i.target.checked},"salary_missing")}>Only with salary</sl-switch>
        <button
          type="button"
          class="btn sm more-btn"
          data-testid="jobs-filters-more"
          data-tutorial="jobs-filters-more"
          aria-expanded=${this.moreOpen?"true":"false"}
          aria-controls="jobs-filters-more-panel"
          @click=${()=>this.moreOpen=!this.moreOpen}
        >
          More filters${s?a`<sl-badge variant="neutral" pill>${s}</sl-badge>`:d}<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
        </button>
      </div>
      ${this.busy?a`<p class="busy-line" data-testid="jobs-filters-busy"><span class="spin" aria-hidden="true"></span>Updating results…</p>`:d}
      ${this.renderMore()} ${this.renderChips()}
    </section>`}};k.styles=[L,Ue,A`
      :host {
        display: block;
        margin-bottom: var(--sp-3);
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .bar,
      .more {
        display: flex;
        flex-wrap: wrap;
        align-items: end;
        gap: var(--sp-2) var(--sp-3);
      }
      .more {
        margin-top: var(--sp-3);
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .ctl {
        display: grid;
        gap: var(--sp-1);
        min-width: 0;
      }
      /* A hand-made label (Salary at least, Must mention) is the sl-select label's twin, so the
         labels of a filter row share one top and one size. */
      .ctl > .field-label {
        line-height: var(--lh);
      }
      .ctl.posted sl-select {
        width: 11rem;
      }
      .ctl.multi sl-select {
        width: 13rem;
      }
      .ctl.level sl-select {
        width: 8rem;
      }
      .joined {
        display: flex;
        gap: var(--sp-1);
      }
      .joined input {
        width: 9rem;
        min-height: var(--ctl-sm, var(--target-min));
        padding: 0 var(--sp-2);
        border: 1px solid var(--line-2);
        border-radius: var(--radius);
        background: var(--panel-2);
        color: var(--text);
        font: var(--fs-sm) / var(--lh-tight) var(--font);
      }
      .joined input:focus-visible,
      .kw input:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .joined sl-select {
        width: 6rem;
      }
      /* Layout only: the currency's label is read, not shown (the pair sits under "Salary at least"). */
      .joined sl-select::part(form-control-label) {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      /* A switch has no label above it: it sits on the controls' line (the row aligns at the end). */
      .switch-tip {
        display: inline-flex;
        align-items: center;
        align-self: end;
      }
      .switch {
        display: flex;
        align-items: center;
        align-self: end;
        min-height: var(--ctl-sm);
      }
      .kw {
        display: grid;
        gap: var(--sp-1);
      }
      .kw input {
        width: 12rem;
        min-height: var(--target-min);
        padding: 0 var(--sp-2);
        border: 1px solid var(--line-2);
        border-radius: var(--radius);
        background: var(--panel);
        color: var(--text);
        font: var(--fs-sm) / var(--lh-tight) var(--font);
      }
      .kw ul {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .more-btn sl-badge {
        margin-inline-start: var(--sp-1);
      }
      .more-btn[aria-expanded='true'] .chev {
        transform: rotate(180deg);
      }
      .save-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        flex-basis: 100%;
      }
      .saved-note {
        color: var(--ok);
        font-size: var(--fs-sm);
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
        margin: var(--sp-3) 0 0;
        padding: 0;
        list-style: none;
      }
      .chips hud-chip::part(chip) {
        padding-inline-end: 0;
        white-space: normal;
      }
      .chip-x {
        min-width: var(--target-min);
        min-height: var(--target-min);
        padding: 0;
      }
      .chips .origin {
        color: var(--muted);
      }
      .note {
        flex-basis: 100%;
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .link-btn {
        padding: 0;
        border: 0;
        background: none;
        color: var(--accent);
        font: inherit;
        text-decoration: underline;
        text-underline-offset: 2px;
        cursor: pointer;
      }
      .link-btn:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .field-error {
        flex-basis: 100%;
      }
      .busy-line {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        margin: var(--sp-2) 0 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      @media (max-width: 599px) {
        .bar > *,
        .more > * {
          flex: 1 1 100%;
        }
        .ctl.posted sl-select,
        .ctl.multi sl-select,
        .kw input {
          width: 100%;
        }
        .ctl.level sl-select {
          width: 100%;
        }
        .joined input {
          flex: 1 1 auto;
          width: auto;
        }
      }
    `];x([j({attribute:!1})],k.prototype,"filters",2);x([j({attribute:!1})],k.prototype,"active",2);x([j({attribute:!1})],k.prototype,"prefs",2);x([j({attribute:!1})],k.prototype,"options",2);x([j({type:Boolean})],k.prototype,"busy",2);x([j({attribute:!1})],k.prototype,"error",2);x([j({attribute:!1})],k.prototype,"regionLabel",2);x([h()],k.prototype,"moreOpen",2);x([h()],k.prototype,"gone",2);x([h()],k.prototype,"note",2);x([h()],k.prototype,"savedNote",2);x([h()],k.prototype,"salaryError",2);k=x([F("hud-jobs-filters")],k);function hs(e,t){const s={posted:"posted_within",salary:"salary_floor",salary_missing:"salary_required",work_mode:"work_modes",employment_type:"employment_types",visa:"visa_sponsorship",must_have:"must_have_keywords",excluded_keyword:"exclude_keywords",source:"sources",eligibility:"hide_ineligible"}[t];return t==="seniority"?e.seniority_min===null&&e.seniority_max===null:!s||e[s]===void 0?!1:!Ge(e,t)}var cs=Object.defineProperty,us=Object.getOwnPropertyDescriptor,B=(e,t,s,i)=>{for(var r=i>1?void 0:i?us(t,s):t,n=e.length-1,o;n>=0;n--)(o=e[n])&&(r=(i?o(t,s,r):o(r))||r);return i&&r&&cs(t,s,r),r};const ps=500;let O=class extends Q{constructor(){super(...arguments),this.plan=null,this.found=0,this.started=0,this.lead="",this.now=Date.now(),this.timer=null}connectedCallback(){super.connectedCallback(),this.timer=setInterval(()=>this.now=Date.now(),ps)}disconnectedCallback(){super.disconnectedCallback(),this.timer&&clearInterval(this.timer),this.timer=null}focusSkip(){this.renderRoot.querySelector('[data-testid="jobs-rank-step-skip"]')?.focus()}render(){const e=this.plan;if(!e)return d;const t=Math.max(0,Math.max(this.now,Date.now())-this.started),s=Math.floor(t/1e3);return a`<div
      class="step"
      id="jobs-rank-step"
      data-testid="jobs-rank-step"
      data-tutorial="jobs-rank-step"
      data-tutorial-busy="Ranking the results with Claude…"
    >
      <p class="head"><span class="spin" aria-hidden="true"></span>${this.lead||"Ranking with Claude…"}</p>
      <p class="plan">${Je(e,this.found)}</p>
      <p class="phase">${Gt(e)}</p>
      <div class="meter">
        <progress data-testid="jobs-rank-step-progress" max="1" .value=${Jt(t,e.timeout_ms)} aria-label="Ranking progress, ${Te(e.timeout_ms)}"></progress>
        <span class="elapsed" aria-hidden="true">${s} s</span><span class="limit" aria-hidden="true">${Te(e.timeout_ms)}</span>
      </div>
      <p class="what">Sends listing text and a profile summary without your name or contacts.</p>
      <div class="acts">
        <button type="button" class="btn" data-testid="jobs-rank-step-skip" data-tutorial="jobs-rank-step-skip" @click=${()=>this.dispatchEvent(new CustomEvent("rank-skip",{bubbles:!0,composed:!0}))}>
          <sl-icon name="skip-forward" aria-hidden="true"></sl-icon>Show without Claude
        </button>
        <button type="button" class="link-btn" data-testid="jobs-rank-step-off" aria-haspopup="dialog" @click=${i=>i.currentTarget.dispatchEvent(new CustomEvent("rank-prefs",{bubbles:!0,composed:!0}))}>Turn Claude ranking off in Preferences</button>
      </div>
    </div>`}};O.styles=[L,A`
      :host {
        display: block;
      }
      .step {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-4) var(--sp-3);
        border: var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin: 0;
        font-size: var(--fs-md);
        font-weight: var(--fw-strong);
      }
      .plan,
      .phase,
      .what {
        margin: 0;
        font-size: var(--fs-sm);
      }
      .phase,
      .what {
        color: var(--muted);
      }
      .meter {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      progress {
        flex: 1 1 12rem;
        height: var(--sp-2);
        accent-color: var(--accent);
      }
      .elapsed,
      .limit {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-variant-numeric: tabular-nums;
      }
      .acts {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2) var(--sp-3);
      }
      .link-btn {
        padding: 0;
        border: 0;
        background: none;
        color: var(--accent);
        font: inherit;
        font-size: var(--fs-sm);
        text-decoration: underline;
        text-underline-offset: 2px;
        cursor: pointer;
      }
      .link-btn:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
    `];B([j({attribute:!1})],O.prototype,"plan",2);B([j({type:Number})],O.prototype,"found",2);B([j({type:Number})],O.prototype,"started",2);B([j()],O.prototype,"lead",2);B([h()],O.prototype,"now",2);O=B([F("hud-rank-step")],O);var fs=Object.defineProperty,bs=Object.getOwnPropertyDescriptor,ve=(e,t,s,i)=>{for(var r=i>1?void 0:i?bs(t,s):t,n=e.length-1,o;n>=0;n--)(o=e[n])&&(r=(i?o(t,s,r):o(r))||r);return i&&r&&fs(t,s,r),r};const Be="Claude ranking is on. Your next search is ranked before it shows";let U=class extends Q{constructor(){super(...arguments),this.answered=null,this.pending=null,this.ctl=new me(this,"Claude ranking offer")}async answer(e){this.pending=e;const t=await this.ctl.run(s=>v.jobs.rerankOffer({answer:e},{signal:s}));if(!t){await this.updateComplete,this.renderRoot.querySelector('[data-testid="jobs-rerank-offer-retry"]')?.focus();return}this.answered=e,e==="on"&&(f(Be),await this.updateComplete,this.renderRoot.querySelector('[data-testid="jobs-rerank-offer-done"]')?.focus()),this.dispatchEvent(new CustomEvent("offer-answered",{detail:{answer:e,preferences:t.preferences},bubbles:!0,composed:!0}))}render(){if(this.answered==="not_now")return d;if(this.answered==="on")return a`<p class="done" data-testid="jobs-rerank-offer-done" tabindex="-1"><sl-icon name="check2" aria-hidden="true"></sl-icon>${Be}.</p>`;const e=this.ctl.busy;return a`<section class="card" data-testid="jobs-rerank-offer" aria-labelledby="offer-h">
      <h3 id="offer-h">Rank results with Claude before showing them?</h3>
      <p>
        Claude puts the best fits first, with a reason for each.<hud-info-tip
          label="About ranking with Claude"
          text="Claude reads the top results and puts the best fits for you first, with a reason for each. It takes a few seconds per search; saved answers are reused for free."
        ></hud-info-tip>
      </p>
      <p class="muted">Sends listing text and a profile summary without your name or contacts, only to the Claude you connected. You can turn it off in Preferences.</p>
      <div class="acts">
        <button type="button" class="btn sm ai solid" data-testid="jobs-rerank-offer-on" aria-busy=${e&&this.pending==="on"?"true":"false"} aria-disabled=${e?"true":"false"} @click=${()=>!e&&void this.answer("on")}>
          ${e&&this.pending==="on"?a`<span class="spin" aria-hidden="true"></span>Turning on…`:"Turn on"}
        </button>
        <button type="button" class="btn ghost sm" data-testid="jobs-rerank-offer-later" aria-busy=${e&&this.pending==="not_now"?"true":"false"} aria-disabled=${e?"true":"false"} @click=${()=>!e&&void this.answer("not_now")}>
          ${e&&this.pending==="not_now"?a`<span class="spin" aria-hidden="true"></span>Saving…`:"Not now"}
        </button>
      </div>
      ${!e&&this.ctl.error?a`<p class="error" role="alert">
            <span>Couldn't save your answer: ${this.ctl.error}</span>
            <button type="button" class="btn sm" data-testid="jobs-rerank-offer-retry" @click=${()=>{this.answer(this.pending??"not_now")}}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>
          </p>`:d}
    </section>`}};U.styles=[L,A`
      :host {
        display: block;
        margin-bottom: var(--sp-3);
      }
      .card {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      h3 {
        margin: 0;
        font-size: var(--fs-md);
      }
      p {
        margin: 0;
      }
      .muted {
        color: var(--muted);
      }
      .acts {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .error {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        color: var(--bad);
      }
      /* The card's main action, without a second .primary in the Results panel (Search stays primary). */
      .btn.cta {
        border-color: var(--accent);
        color: var(--accent);
      }
      .done {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        color: var(--ok);
        font-size: var(--fs-sm);
      }
    `];ve([h()],U.prototype,"answered",2);ve([h()],U.prototype,"pending",2);U=ve([F("hud-rerank-offer")],U);const ms=100,z=50;function gs(e,t,s){return s<=0||e!=="j"&&e!=="k"?null:t<0?0:e==="j"?Math.min(t+1,s-1):Math.max(t-1,0)}function Ne(e,t){return e<=ms?e:Math.min(e,Math.max(t,z))}const He=(e,t)=>{const s=e.slice(0,t).join(", ");return e.length>t?`${s} +${e.length-t}`:s},vs=e=>/^[A-Z][a-z]/.test(e)?e[0].toLowerCase()+e.slice(1):e;function ys(e){const t=e.map(vs),[s,i]=t;if(s&&i){const r=n=>n.slice(n.lastIndexOf(" ")+1);if(s.includes(" ")&&i.includes(" ")&&r(s)===r(i))return[`${s.slice(0,s.lastIndexOf(" "))} and ${i}`]}return t}function ws(e){const t=e.explanation,s=[];if(t&&Array.isArray(t.features)&&t.features.length){const n=ys(t.features.slice(0,2).map(o=>o.label));s.push(t.ranking==="learned"?`Learned ranking leans on ${n.join(" and ")}`:`Mostly ${n.join(" and ")}`)}const i=t?.matched?.length?t.matched:e.matched??[];i.length&&s.push(`You match ${He(i,3)}`);const r=t?.gaps??[];return r.length&&s.push(`${r.length===1?"Gap":"Gaps"}: ${He(r,2)} (not added to your resume)`),s.join(" · ")}function ks(e,t){const s=new Set(t.hidden),i=new Set(t.results),r=new Set(e.results),n=e.results.filter(w=>s.has(w)).length,o=e.hidden.filter(w=>i.has(w)).length,l=e.results.filter(w=>i.has(w)),p=new Set(l),y=new Map(l.map((w,S)=>[w,S])),m=t.results.filter(w=>p.has(w)&&r.has(w));let g=0,$=0;return m.forEach((w,S)=>{const N=y.get(w)??S;S<N?g+=1:S>N&&($+=1)}),{hidden:n,back:o,up:g,down:$}}function $s(e){const t=[e.hidden?`${e.hidden} now hidden`:"",e.back?`${e.back} back in the results`:"",e.up?`${e.up} moved up`:"",e.down?`${e.down} moved down`:""].filter(Boolean);return t.length?t.join(", "):"No change to these results"}var js=Object.defineProperty,xs=Object.getOwnPropertyDescriptor,V=(e,t,s,i)=>{for(var r=i>1?void 0:i?xs(t,s):t,n=e.length-1,o;n>=0;n--)(o=e[n])&&(r=(i?o(t,s,r):o(r))||r);return i&&r&&js(t,s,r),r};let M=class extends Q{constructor(){super(...arguments),this.restore=null,this.savedHere=!1}get dirty(){return!!this.form?.dirty}get saving(){return!!this.form?.saving}get stateText(){return this.form?.stateText??""}save(){return this.form?.save()??Promise.resolve()}discard(){this.form?.discard()}takeDraft(){return this.form?.takeDraft()}async focusFirst(){await this.updateComplete,await this.form?.focusFirst()}async focusField(e){await this.updateComplete,await this.form?.focusField(e)}render(){return a`<hud-settings-preferences embedded external-bar .active=${!0} .restore=${this.restore} @hud-prefs-saved=${()=>this.savedHere=!0}></hud-settings-preferences>`}};M.styles=[L,ct,A`
      :host {
        display: block;
      }
      /* One column in the drawer. Save, Discard and the state are in the drawer's footer (Jobs). */
      .two {
        grid-template-columns: minmax(0, 1fr);
      }
      .panel {
        padding: var(--sp-3);
      }
    `];V([j({attribute:!1})],M.prototype,"restore",2);V([be("hud-settings-preferences")],M.prototype,"form",2);V([j({type:Boolean,reflect:!0,attribute:"data-saved"})],M.prototype,"savedHere",2);M=V([F("hud-jobs-prefs")],M);var Ss=Object.defineProperty,_s=Object.getOwnPropertyDescriptor,q=(e,t,s,i)=>{for(var r=i>1?void 0:i?_s(t,s):t,n=e.length-1,o;n>=0;n--)(o=e[n])&&(r=(i?o(t,s,r):o(r))||r);return i&&r&&Ss(t,s,r),r};const ze=1e3,Cs=3e4,Rs="The first refresh reads every company board and job site you have on, about one request a second per site, and takes about 5 minutes. Search works while it runs; results grow as boards finish. After that it refreshes in the background.";let R=class extends Q{constructor(){super(...arguments),this.st=null,this.loading=!0,this.error="",this.absent=!1,this.starting=!1,this.now=Date.now(),this.live="",this.poll=null,this.ticker=null,this.watching=!1,this.lastEmpty=null}connectedCallback(){super.connectedCallback(),this.load(),this.ticker=setInterval(()=>this.now=Date.now(),Cs)}disconnectedCallback(){super.disconnectedCallback(),this.poll&&clearTimeout(this.poll),this.ticker&&clearInterval(this.ticker),this.poll=null,this.ticker=null}async load(){this.poll&&clearTimeout(this.poll),this.poll=null;try{const e=await v.jobsIndex.status();this.absent=!1,this.error="",this.now=Date.now();const t=this.watching;this.st=e,this.emitState(),e.running?(this.watching=!0,this.poll=setTimeout(()=>{this.load()},ze)):t&&(this.watching=!1,this.live=ut(e.last_run),f(this.live),this.dispatchEvent(new CustomEvent("index-refreshed",{detail:e.last_run??{},bubbles:!0,composed:!0})))}catch(e){e instanceof _&&e.status===404?this.absent=!0:this.watching?this.poll=setTimeout(()=>{this.load()},ze*3):this.error=e instanceof Error?e.message:String(e)}finally{this.loading=!1}}emitState(){const e=!!this.st&&Re(this.st);e!==this.lastEmpty&&(this.lastEmpty=e,this.dispatchEvent(new CustomEvent("index-state",{detail:{empty:e},bubbles:!0,composed:!0})))}async build(e){await this.start(e)}async start(e){if(!(this.starting||this.st?.running)){this.starting=!0;try{const t=await v.jobsIndex.refresh(e?{signal:e}:void 0);this.watching=!0,this.live=t.joined?"A refresh is already running: showing it.":"Refreshing your job index.",this.st={...this.st??{},running:!0,cancelling:!1,progress:t.progress??null},this.emitState(),this.now=Date.now(),this.poll&&clearTimeout(this.poll),this.poll=setTimeout(()=>{this.load()},150)}finally{this.starting=!1}}}async refresh(){try{await this.start()}catch(e){C.show({message:`Refresh didn't start: ${e instanceof Error?e.message:String(e)}`,variant:"error",key:"index-refresh",action:{label:"Retry",run:()=>{this.refresh()}}})}}async cancel(){if(this.st){this.st={...this.st,cancelling:!0};try{await v.jobsIndex.cancel(),this.live="Stopping after the requests in flight. Everything fetched so far is kept."}catch(e){this.st={...this.st,cancelling:!1},C.show({message:`Couldn't cancel: ${e instanceof Error?e.message:String(e)}`,variant:"error",key:"index-refresh"})}}}renderRunning(e){const t=e.progress,s=t?pt(t):0;return a`<div class="row" role="group" aria-label="Job index refresh">
      <span class="spin" aria-hidden="true"></span>
      <span data-testid="index-progress" id="index-progress">${t?ft(t,this.now):"Refreshing…"}</span>
      <progress data-testid="index-progress-bar" max="100" value=${s} aria-label="Refresh progress" aria-describedby="index-progress"></progress>
      <button type="button" class="btn sm ghost" data-testid="index-cancel" ?disabled=${e.cancelling} aria-busy=${e.cancelling?"true":"false"} @click=${()=>{this.cancel()}}>
        ${e.cancelling?"Stopping…":"Cancel"}
      </button>
      <button type="button" class="btn sm info" data-testid="index-refresh" disabled title="A refresh is running">
        <sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Refresh now
      </button>
    </div>`}render(){if(this.absent)return d;const e=a`<span class="sr" data-testid="index-live" role="status" aria-live="polite">${this.live}</span>`;if(this.loading&&!this.st)return a`<div class="row line" data-testid="index-loading" aria-busy="true"><span class="spin" aria-hidden="true"></span>Loading your job index…</div>${e}`;if(this.error&&!this.st)return a`<div class="row" data-testid="index-error" role="alert">
          <span class="err"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>Couldn't read your job index.</span>
          <button type="button" class="btn sm" data-testid="index-retry" @click=${()=>{this.load()}}>Retry</button>
          <hud-info-tip label="Why the job index failed" text=${this.error}></hud-info-tip>
        </div>${e}`;const t=this.st;if(!t)return e;if(t.running)return a`${this.renderRunning(t)}${e}`;if(Re(t))return e;const s=bt(t.index,this.now);return a`<div class="row">
        <span class="line" data-testid="index-line">${t.index?mt(t.index,this.now):""}</span>
        <hud-info-tip label="About your job index" text=${gt(t,this.now)}></hud-info-tip>
        ${s?a`<span class="stale" data-testid="index-stale"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>${s}</span>`:d}
        <button type="button" class="btn sm info" data-testid="index-refresh" aria-busy=${this.starting?"true":"false"} ?disabled=${this.starting} @click=${()=>{this.refresh()}}>
          ${this.starting?a`<span class="spin" aria-hidden="true"></span>Starting…`:a`<sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Refresh now`}
        </button>
      </div>${e}`}};R.styles=[L,A`
      :host {
        display: block;
        margin: var(--sp-2) 0;
        font-size: var(--fs-sm);
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        min-height: 2rem;
      }
      .line {
        color: var(--muted);
      }
      .stale {
        color: var(--warn);
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
      }
      .err {
        color: var(--bad);
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
      }
      progress {
        width: min(16rem, 100%);
        height: 0.5rem;
        accent-color: var(--info, var(--accent));
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
    `];q([h()],R.prototype,"st",2);q([h()],R.prototype,"loading",2);q([h()],R.prototype,"error",2);q([h()],R.prototype,"absent",2);q([h()],R.prototype,"starting",2);q([h()],R.prototype,"now",2);q([h()],R.prototype,"live",2);R=q([F("hud-index-status")],R);var Es=Object.defineProperty,Os=Object.getOwnPropertyDescriptor,u=(e,t,s,i)=>{for(var r=i>1?void 0:i?Os(t,s):t,n=e.length-1,o;n>=0;n--)(o=e[n])&&(r=(i?o(t,s,r):o(r))||r);return i&&r&&Es(t,s,r),r};const qs="Searches your switched-on job portals and watchlist, scored 0–100 by match.",ne='Searches the job portal feeds you switched on (Remote OK, We Work Remotely, Himalayas, Remotive, Hacker News "Who is hiring?" and more) and your company watchlist, in Settings → Job sources. Score = 0–100 match on skills, must-haves, level, title, location, recency, watchlist and source, weighted by your preferences. Open “Why this ranks” on a result for details.',Ds=1e4,oe=e=>`why-${e.replace(/[^a-z0-9-]/gi,"")}`;let c=class extends Qe{constructor(){super(...arguments),this.q="",this.location="",this.remoteOnly=!1,this.searching=!1,this.searchStarted=0,this.status=ne,this.searched=!1,this.searchError=null,this.sourceErrors=[],this.also=[],this.ranking=null,this.rs=wt(),this.indexEmpty=!1,this.filtered=[],this.filteredCounts={},this.showHidden=!1,this.fb={},this.showDismissed=!1,this.fbErr=new Map,this.fbBusy=new Set,this.selected=new Set,this.built=new Set,this.queued=new Set,this.newIds=new Set,this.newKind="run",this.newOnly=!1,this.indexFresh=!1,this.seenBusy=!1,this.whyOpen=new Set,this.sort="fit",this.rerank={kind:"hidden"},this.shortlist=null,this.shortlistError="",this.undo=null,this.now=Date.now(),this.ssQuery=null,this.ssBusy=!1,this.ssError=null,this.feedRequested=0,this.prefsOpen=!1,this.prefsDraft=null,this.prefsChange={kind:"none"},this.prefsBar={dirty:!1,saving:!1,stateText:""},this.prefsSavedHere=!1,this.quick={},this.active=[],this.refiltering=!1,this.refilterError=null,this.filterError=null,this.didYouMean=[],this.turningOff=null,this.parsed=null,this.hasMore=!1,this.offerShow=!1,this.eligOpen=new Set,this.savedPrefs=null,this.inferred=[],this.regionsInUse=null,this.filterOptions=null,this.moreLead="",this.dymPressed=null,this.names=new Map,this.searchCtrl=null,this.rerankCtrl=null,this.rerankCancelled=null,this.searchId=null,this.rerankInfo=null,this.prefsLead=null,this.ticker=null,this.undoTimer=null,this.undoHover=!1,this.shownRun=null,this.lastQuery=null,this.pendingSave=!1,this.beforeTutorial=null,this.realPrefsDraft=null,this.onSandbox=e=>{this.sandboxChanged(e.detail?.on===!0)},this.onPrefsSaved=()=>{this.loadPrefs()},this.ai=new et(this,tt),this.onAssistantChanged=e=>{(e.detail?.areas??[]).includes("jobs")&&this.searchId&&this.searched&&!this.searching&&this.refilter(!0)},this.refilterDebounce=new Wt(Pt),this.refilterCtrl=null,this.lastChange=null,this.more=new me(this,"Load more results"),this.pendingPage=null,this.offerAnswered=!1,this.scoreOrder=!1,this.moreUserCancel=!1,this.moreStale=!1,this.prefsGen=0,this.sentFilters="{}",this.appliedQuick={},this.hiddenWatch=new MutationObserver(()=>{this.hidden?this.onLeave():P.active.get()||v.jobsIndex.visit().catch(()=>{})}),this.offGoto=null,this.gotoListing=null,this.regionLabel=e=>this.filterOptions?.regions.find(t=>t.code===e)?.label??e,this.prefsOpener=null}async showGotoListing(e){let t;try{t=(await v.jobs.listing(e)).listing}catch{return!1}this.gotoListing=t,await this.updateComplete;const s=this.renderRoot.querySelector('[data-testid="jobs-goto-listing"]');return s?.scrollIntoView?.({block:"center"}),s?.querySelector("h3, .job-row")?.focus({preventScroll:!0}),f(`Showing ${t.title} at ${t.company}: it isn't in the current results.`),!0}renderGotoListing(){const e=this.gotoListing;return e?a`<section class="goto-listing" data-testid="jobs-goto-listing" aria-labelledby="jobs-goto-h">
      <div class="goto-head">
        <h3 id="jobs-goto-h" tabindex="-1">From the assistant: not in the current results</h3>
        <button type="button" class="btn sm ghost" data-testid="jobs-goto-close" aria-label="Close the listing from the assistant" @click=${()=>{this.gotoListing=null,this.updateComplete.then(()=>this.renderRoot.querySelector("#jobs-results")?.focus())}}><sl-icon name="x-lg" aria-hidden="true"></sl-icon>Close</button>
      </div>
      ${this.renderRow(e,{shortlist:!0})}
    </section>`:d}connectedCallback(){super.connectedCallback(),st(),this.hiddenWatch.observe(this,{attributes:!0,attributeFilter:["hidden"]}),window.addEventListener(W.sandbox,this.onSandbox),window.addEventListener(W.preferencesSaved,this.onPrefsSaved),window.addEventListener(je,this.onAssistantChanged),this.offGoto=it(this,["job","preferences","jobs_run"],()=>!0,async e=>{if(await this.updateComplete,e.kind==="jobs_run")return this.runFromAssistant(e);if(e.kind==="preferences"){const s=this.renderRoot.querySelector('[data-testid="jobs-prefs-open"], [data-testid="jobs-filtered-edit"]');return await this.openPrefs(new CustomEvent("goto",{composed:!0})),s?.blur(),!0}if(!e.id)return!1;const t=this.renderRoot.querySelector(`.job-row[data-job-id="${CSS.escape(e.id)}"]`);return t?(this.whyOpen.has(e.id)||this.toggleWhy(e.id),t.scrollIntoView?.({block:"center"}),t.focus({preventScroll:!0}),!0):this.showGotoListing(e.id)}),this.loadPrefs(),P.active.get()||v.jobsIndex.visit().catch(()=>{}),P.active.get()&&this.sandboxChanged(!0),this.ticker=setInterval(()=>{(this.searching||this.rerank.kind==="busy"||this.prefsChange.kind==="busy")&&(this.now=Date.now())},500)}disconnectedCallback(){super.disconnectedCallback(),this.hiddenWatch.disconnect(),window.removeEventListener(W.sandbox,this.onSandbox),window.removeEventListener(W.preferencesSaved,this.onPrefsSaved),window.removeEventListener(je,this.onAssistantChanged),this.offGoto?.(),this.refilterDebounce.cancel(),this.refilterCtrl?.abort(),this.ticker&&clearInterval(this.ticker),this.undoTimer&&clearTimeout(this.undoTimer),this.searchCtrl?.abort(),this.rerankCtrl?.abort()}updated(e){if(e.has("route")){this.loadShortlist();const[t,s]=this.route;t==="run"&&s&&s!==this.shownRun&&this.showSavedRun(s),t==="save-search"&&(this.pendingSave=!0,setTimeout(()=>this.runPendingSave(),0))}}focusHeading(){this.pendingSave?this.runPendingSave():super.focusHeading()}runPendingSave(){this.pendingSave&&(this.pendingSave=!1,history.replaceState(null,"","#jobs"),this.openSaveSearch())}async sandboxChanged(e){const t=this;if(e){if(this.beforeTutorial)return;if(this.searchCtrl?.abort(),this.prefsOpen){const r=this.renderRoot.querySelector("hud-jobs-prefs")?.takeDraft();r!==void 0&&(this.prefsDraft=r)}this.beforeTutorial=Object.fromEntries(c.FEED_KEYS.map(r=>[r,t[r]])),this.stopRerank(),this.realPrefsDraft=this.prefsDraft,this.dropModals(),this.stopRefilter(),this.cancelMore(),this.more.clear(),this.resetPrefs(),this.loadPrefs();return}const s=this.beforeTutorial;if(this.beforeTutorial=null,!s)return;this.dropModals(),this.prefsDraft=this.realPrefsDraft,this.realPrefsDraft=null,this.searchCtrl?.abort(),this.stopRerank(),this.undo&&this.closeUndo(!1),this.stopRefilter(),this.cancelMore(),this.more.clear();for(const r of c.FEED_KEYS)t[r]=s[r];const i=s.rerank;this.rerank=i.kind==="busy"||i.kind==="step"?{kind:"note",message:"The ranking was stopped when the tutorial started; showing the match-score order.",retry:!0,fallback:!0,action:"retry"}:i,i.kind==="step"&&(this.rs={...this.rs,results:[...this.rs.stage3]}),this.searchId&&this.searched&&JSON.stringify(this.quick)!==JSON.stringify(this.appliedQuick)&&this.refilter(),this.resetPrefs(),this.loadPrefs(),await this.loadShortlist()}dropModals(){const e=this.shadowRoot?.activeElement??null,t=this.renderRoot.querySelector("hud-drawer"),s=this.prefsOpen&&!!e&&!!t?.contains(e),i=!!this.dialog?.open&&!!e&&this.dialog.contains(e);this.prefsOpen=!1,this.prefsDraft=null,this.prefsChange={kind:"none"},this.dialog?.open&&this.dialog.close(),this.ssQuery=null,this.ssError=null,this.ssBusy=!1;const r=s?this.prefsOpener??'[data-testid="jobs-prefs-open"]':i?'[data-testid="jobs-save-search"]':null;r&&this.updateComplete.then(()=>(typeof r=="string"?this.renderRoot.querySelector(r):r)?.focus())}async focusIn(e,t){await this.updateComplete,(this.renderRoot.querySelector(`#jobs-results .job-row[data-job-id="${CSS.escape(e)}"]`)??this.renderRoot.querySelector(`#jobs-dismissed .job-row[data-job-id="${CSS.escape(e)}"]`))?.querySelector(`[data-testid="${t}"]`)?.focus()}async focusSel(e){await this.updateComplete,this.renderRoot.querySelector(e)?.focus()}fbOf(e){return this.fb[e]??{}}setFb(e,t){this.fb={...this.fb,[e]:t}}setErr(e,t){const s=new Map(this.fbErr);t?s.set(e,t):s.delete(e),this.fbErr=s}setBusy(e,t){const s=new Set(this.fbBusy);t?s.add(e):s.delete(e),this.fbBusy=s}async loadNames(){if(!this.names.size)try{const e=await v.portals.list();this.names=new Map(e.portals.map(t=>[t.id,t.name]))}catch{}}async runFromAssistant(e){switch(e.op){case"search":return e.q?.trim()?(this.q=e.q.trim(),this.location=e.location?.trim()??"",this.remoteOnly=!!e.remote_only,await this.updateComplete,await this.search(),!0):!1;case"refilter":return this.searchId?(await this.refilter(),!0):(f("Search first: there are no results to filter."),!0);case"more":return!this.searchId||!this.hasMore?(f("There are no more results to load for this search."),!0):(await this.loadMore(),!0);case"rerank":return!this.searchId||!this.rerankInfo?(f("Search first: there are no results to rank."),!0):(await this.runRerank(),!0);default:return!1}}async search(e,t){e?.preventDefault();const s=t?.q??this.q.trim();if(!s)return this.status="Type what you are looking for first.",f(this.status),this.queryInput.focus(),!1;const i=t??{q:s,location:this.location.trim()||null,remote_only:this.remoteOnly};this.stopRerank(),this.stopRefilter(),this.cancelMore(),this.more.clear(),this.scoreOrder=!1,this.searchCtrl?.abort();const r=new AbortController;this.searchCtrl=r,this.searching=!0,this.searchError=null,this.searchStarted=Date.now(),this.now=Date.now();let n=!1;const o=setTimeout(()=>{n=!0,r.abort()},K);try{const l={...this.quick},p={...i,...Object.keys(l).length?{filters:l}:{}},y=await v.jobs.search(p,{signal:r.signal}),m=y;if(await this.loadNames(),this.searchCtrl!==r)return!1;const g=Ot(m,this.names);if(g)return this.searchError={message:g,query:i},this.status="",!1;this.shownRun=null,this.lastQuery=i,this.apply(m,new Set(m.new_ids??[])),this.newKind="visit",this.indexFresh=!1,this.status=xt(m,this.names),this.searchId=m.search_id??null,this.rerankInfo=m.rerank??null,this.sentFilters=JSON.stringify(l),this.appliedQuick=l;const $=y.rank_step;return JSON.stringify(this.quick)!==this.sentFilters?(this.rerank={kind:"hidden"},this.refiltering=!0,this.refilterDebounce.schedule(()=>{this.refilter()})):$?.will_run&&this.rs.stage3.length>=2?this.runStep($,this.rs.results.length):$?this.showPlan($):this.maybeRerank(),await this.updateComplete,b("jobs:results"),!0}catch(l){return this.searchCtrl!==r||(D(l)&&n?(this.searchError={message:`The search took too long (over ${K/1e3} s) and was stopped. The job sites may be slow or unreachable: check your connection, then retry.`,query:i},this.status=""):D(l)?(this.status="Search cancelled.",f(this.status)):l instanceof _&&l.status===400&&T(l.field)?(this.filterError={field:l.field??"",message:l.message},this.status=""):(this.searchError={message:l instanceof Error?l.message:String(l),query:i},this.status="")),!1}finally{clearTimeout(o),this.searchCtrl===r&&(this.searchCtrl=null,this.searching=!1)}}cancelSearch(){this.searchCtrl?.abort()}apply(e,t){const s=e.results??[],i=e;this.searched=!0,this.searchError=null,this.sourceErrors=e.errors??[],this.also=e.also??[],this.ranking=e.ranking??"hand",this.rs={results:s,stage3:Ae(s),dismissed:e.dismissed??[],places:new Map},this.active=i.active_filters??[],i.regions_in_use&&(this.regionsInUse=i.regions_in_use),this.didYouMean=i.did_you_mean??[],this.parsed=i.query??null,this.hasMore=!!i.has_more,this.offerShow=!!i.rerank_offer?.show&&!this.offerAnswered,this.refilterError=null,this.filterError=null,this.eligOpen=new Set,this.filtered=e.filtered??[],this.filteredCounts=e.filtered_counts??{},this.showHidden=!1,this.fb=e.feedback??{},this.showDismissed=!1,this.fbErr=new Map,this.selected=new Set,this.newIds=t,this.newOnly=!1,this.whyOpen=new Set,this.feedRequested=0}async showSavedRun(e){this.shownRun=e,this.stopRerank(),this.stopRefilter(),this.cancelMore(),this.more.clear(),this.scoreOrder=!1,this.status="Loading the results of that run…";try{const t=await v.savedSearches.runResults(e);await this.loadNames();const s=t.run?.query??{};this.apply(t,new Set(t.new??[])),this.newKind="run",this.searchId=null,this.rerankInfo=null,this.q=s.q??"",this.location=s.location??"",this.remoteOnly=!!s.remote_only,this.lastQuery=s.q?{q:s.q,location:s.location??null,remote_only:!!s.remote_only}:null;const i=this.newIds.size,r=this.rs.results.length;this.status=`Saved search “${s.q??""}”, run ${rt(t.run?.started_ms)}: ${i} new match${i===1?"":"es"} of ${r} listing${r===1?"":"s"}. Search again for the latest.`,await this.focusSel("#jobs-results"),b("jobs:run-shown")}catch(t){if(D(t)){this.status="";return}this.status=`Couldn't load that run: ${t instanceof Error?t.message:String(t)}`,C.show({message:this.status,variant:"error",key:"jobs-run",action:{label:"Retry",run:()=>{this.showSavedRun(e)}}})}}stopRerank(){const e=this.rerankCtrl;this.rerankCtrl=null,e?.abort(),this.rerank={kind:"hidden"}}maybeRerank(){const e=this.rerankInfo;if(!e||!e.enabled||this.rs.stage3.length<2){this.rerank={kind:"hidden"};return}if(!e.connected){this.rerank={kind:"offline"};return}this.runRerank()}showPlan(e){if(e.applied==="cached"&&this.rs.results.some(s=>s.rerank)){const s="Reranked by Claude from saved rankings (no new request). Reasons are in “Why this ranks”.";this.rerank={kind:"done",message:s,usage:`${e.usage.used} of ${e.usage.cap} today`};return}const t=Xt(e);if(t&&t.kind==="fallback"){this.fallback(t);return}this.rerank=e.skipped==="not_connected"&&this.rerankInfo?.enabled?{kind:"offline"}:{kind:"hidden"}}async runStep(e,t){const s=this.searchId;if(!s)return;this.rerankCtrl?.abort();const i=new AbortController;this.rerankCtrl=i,this.dropPrefsLead(),this.rerank={kind:"step",plan:e,started:Date.now(),found:t};let r=!1;const n=setTimeout(()=>{r=!0,i.abort()},Ie(e));f(`Ranking with Claude… ${Je(e,t)}`),await this.updateComplete,b("jobs:rank-step-started");try{const o=await v.jobs.rerank({search_id:s,mode:"before_show"},{signal:i.signal});if(i!==this.rerankCtrl)return;const l=re(o),p=this.stepHasFocus();if(l.kind==="applied"&&this.useRerank(o)){await this.updateComplete,p&&this.feedRows()[0]?.focus(),b("jobs:rank-step-done");return}await this.fallback(l.kind==="fallback"?l:{kind:"fallback",notice:"Claude’s ranking couldn’t be used; showing the match-score order.",action:"retry",status:"invalid"})}catch(o){if(r&&i===this.rerankCtrl){await this.fallback({kind:"fallback",notice:fe(e.timeout_ms),action:"retry",status:"timed_out"});return}if(i.signal.aborted||D(o)||i!==this.rerankCtrl)return;const l=o instanceof Error?o.message:String(o),p=o instanceof _&&o.status===409;await this.fallback({kind:"fallback",notice:`Claude’s ranking couldn’t be used (${l}); showing the match-score order.`,action:p?null:"retry",status:"failed"})}finally{clearTimeout(n),this.rerankCtrl===i&&(this.rerankCtrl=null)}}async fallback(e){const t=this.stepHasFocus();this.rs={...this.rs,results:[...this.rs.stage3]},this.rerank={kind:"note",message:e.notice,retry:e.action==="retry",status:e.status,fallback:!0,action:e.action},f(e.notice),await this.updateComplete,t&&(this.renderRoot.querySelector("#jobs-rerank button, #jobs-rerank a")??this.feedRows()[0])?.focus(),b("jobs:rank-step-fallback")}stepHasFocus(){const e=this.renderRoot.querySelector("hud-rank-step");return!!e&&(e===this.shadowRoot?.activeElement||!!e.shadowRoot?.activeElement)}async skipStep(){const e=this.rerankCtrl;this.rerankCtrl=null,this.rerankCancelled=e,e?.abort(),this.scoreOrder=!0,this.rs={...this.rs,results:[...this.rs.stage3]},this.rerank={kind:"skipped"},f(Me().note),await this.updateComplete,this.feedRows()[0]?.focus(),b("jobs:rank-step-cancelled")}async setRerank(e){const t=this.renderRoot.querySelector("#jobs-rerank"),s=!!t&&t.contains(this.shadowRoot?.activeElement??null);if(this.rerank=e,!s)return;await this.updateComplete;const i=this.renderRoot.querySelector("#jobs-rerank");(i?.querySelector("button, a")??i)?.focus()}async runRerank(){if(!this.searchId||!this.rerankInfo)return;this.scoreOrder=!1,this.rerankCtrl?.abort();const e=new AbortController;this.rerankCtrl=e;const t=Math.min(this.rerankInfo.top_n??20,this.rs.stage3.length);this.dropPrefsLead(),this.now=Date.now(),await this.setRerank({kind:"busy",n:t,started:Date.now()}),await this.updateComplete,b("jobs:rerank-started");try{const s=await v.jobs.rerank({search_id:this.searchId,mode:"on_demand"},{signal:e.signal});if(e!==this.rerankCtrl)return;if(s.status==="applied"||s.status==="cached")this.useRerank(s)||await this.note("Rerank not applied; showing the match-score order.",!1);else if(s.status==="off"||s.status==="too_few")this.rerank={kind:"hidden"};else{const i=re(s);i.kind==="fallback"&&await this.setRerank({kind:"note",message:i.notice,retry:i.action==="retry",status:i.status,fallback:!0,action:i.action}).then(()=>f(i.notice))}}catch(s){if(e.signal.aborted||D(s)){this.rerankCancelled===e&&(await this.note("Rerank cancelled; showing the match-score order.",!0),await this.updateComplete,b("jobs:rerank-cancelled"));return}if(e!==this.rerankCtrl)return;const i=s instanceof Error?s.message:String(s);await this.note(`Rerank failed: ${i}. Showing the match-score order.`,!(s instanceof _&&s.status===409))}finally{this.rerankCtrl===e&&(this.rerankCtrl=null)}}cancelRerank(){const e=this.rerankCtrl;this.rerankCtrl=null,this.rerankCancelled=e,e?.abort()}async note(e,t,s){await this.setRerank({kind:"note",message:e,retry:t,status:s}),f(e)}useRerank(e){const t=Ee(this.rs.stage3,this.rs.dismissed,e);if(!t)return!1;this.rs={...this.rs,results:t};const s=e.usage?`${e.usage.used} of ${e.usage.cap} today`:"",i=`Reranked by Claude: top ${(e.order??[]).length} ranked${e.status==="cached"?" (saved answer, no new request)":""}. Reasons are in “Why this ranks”.`;return this.setRerank({kind:"done",message:i,usage:s}).then(()=>this.updateComplete).then(()=>b("jobs:reranked")),f(i),!0}undoRerank(e){this.scoreOrder=!0;const t=this.rs.results;this.rs={...this.rs,results:[...this.rs.stage3]},this.setRerank({kind:"stage3",claude:t,message:e.message,usage:e.usage}).then(()=>this.updateComplete).then(()=>b("jobs:rerank-undone")),f("Showing the match-score order")}redoRerank(e){this.scoreOrder=!1;const t=new Set(this.rs.stage3.map(r=>r.id)),s=e.claude.filter(r=>t.has(r.id)),i=this.rs.stage3.filter(r=>!s.some(n=>n.id===r.id));this.rs={...this.rs,results:[...s,...i]},this.setRerank({kind:"done",message:e.message,usage:e.usage}),f("Showing Claude’s order")}resetPrefs(){this.prefsGen++,this.savedPrefs=null,this.inferred=[],this.regionsInUse=null}async loadPrefs(){const e=++this.prefsGen;try{const t=await v.preferences.get();if(e!==this.prefsGen)return;this.savedPrefs=t.preferences,this.inferred=t.work_regions_inferred??[],this.regionsInUse=t.regions_in_use??null}catch{}if(!this.filterOptions)try{this.filterOptions=await v.jobs.filterOptions()}catch{}}stopRefilter(){this.refilterDebounce.cancel(),this.refilterCtrl?.abort(),this.refilterCtrl=null,this.refiltering=!1}onFilters(e){if(this.quick=e.filters,this.lastChange=e,this.filterError=null,this.refilterError=null,this.cancelMore(),!this.searchId||!this.searched||this.searching){this.searching||f("The filters apply to your next search"),this.updateComplete.then(()=>this.filtersSignal(e));return}this.refiltering=!0,this.refilterDebounce.schedule(()=>{this.refilter()})}filtersSignal(e){e.cause==="remove"?b("jobs:filter-chip-removed"):e.cause==="clear"?b("jobs:filters-cleared"):b("jobs:filters-changed")}async refilter(e=!1){const t=this.searchId;if(!t)return!1;this.refilterCtrl?.abort();const s=new AbortController;this.refilterCtrl=s,this.refiltering=!0,this.refilterError=null;const i={...this.quick};try{const r=await v.jobs.refilter({search_id:t,filters:i},{signal:s.signal});if(s!==this.refilterCtrl||this.searchId!==t)return!1;this.appliedQuick=i,this.applyRefilter(r);const n=this.lastChange,o=n?.kind?r.active_filters.find(p=>p.kind===n.kind):void 0,l=`${this.rs.results.length} shown`;return e||f(o&&n?.cause==="set"?`${Nt(o.kind,o.hidden)} · ${l}`:`${l} · ${this.filtered.length} hidden by your filters`),await this.updateComplete,n&&this.filtersSignal(n),!0}catch(r){return s!==this.refilterCtrl||D(r)||(r instanceof _&&r.status===409?(this.refilterError={message:"These results are no longer the latest search: search again to filter them.",stale:!0},await this.focusSel('[data-testid="jobs-search"]')):r instanceof _&&r.status===400&&r.field?this.filterError={field:r.field,message:r.message}:this.refilterError={message:`Couldn't apply the filters: ${r instanceof Error?r.message:String(r)}. The results below are from before the change.`,stale:!1}),!1}finally{s===this.refilterCtrl&&(this.refilterCtrl=null,this.refiltering=!1)}}applyRefilter(e){const t=e.results,s=Ae(t),i=this.scoreOrder?s:t;if(this.rs={results:i,stage3:s,dismissed:e.dismissed??[],places:new Map},this.filtered=e.filtered,this.filteredCounts=e.filtered_counts??{},this.active=e.active_filters??[],e.regions_in_use&&(this.regionsInUse=e.regions_in_use),this.didYouMean=e.did_you_mean??[],this.fb={...this.fb,...e.feedback??{}},this.selected=new Set([...this.selected].filter(r=>i.some(n=>n.id===r))),this.feedRequested=0,(this.rerank.kind==="busy"||this.rerank.kind==="step")&&this.stopRerank(),this.scoreOrder){this.rerank.kind!=="skipped"&&this.rerank.kind!=="stage3"&&(this.rerank={kind:"skipped"});return}this.rerankInfo?.enabled&&e.unjudged_top>0&&this.rs.results.length>=2?this.rerank={kind:"unranked",n:e.unjudged_top}:i.some(r=>r.rerank)?this.rerank={kind:"done",message:"Reranked by Claude from saved rankings (no new request). Reasons are in “Why this ranks”.",usage:""}:(this.rerank.kind==="done"||this.rerank.kind==="stage3"||this.rerank.kind==="unranked")&&(this.rerank={kind:"hidden"})}onFiltersSaved(e){this.quick={},this.loadPrefs(),this.searchId&&this.searched&&!this.searching&&this.refilter(!0)}async useSuggestion(e){this.dymPressed=e;let t=!1;e.filters_patch?(this.onFilters({filters:{...this.quick,...e.filters_patch},cause:"set"}),this.refilterDebounce.cancel(),t=await this.refilter()):e.q&&(this.q=e.q,t=await this.search()),this.dymPressed=null,t&&await this.focusSel("#h-results")}cancelMore(){this.moreUserCancel=!1,this.pendingPage=null,this.more.cancel(!0)}userCancelMore(){this.moreUserCancel=!0,this.more.cancel(),this.focusLoadMore()}async focusLoadMore(){await this.updateComplete,(this.renderRoot.querySelector('[data-testid="jobs-load-more"]:not([disabled])')??this.renderRoot.querySelector('[data-testid="jobs-totals"]'))?.focus()}async loadMore(){const e=this.searchId;if(!e||this.more.busy||this.refiltering)return;this.filterError=null,this.pendingPage=null,this.moreUserCancel=!1,this.moreStale=!1,this.moreLead="";let t="";const s=!!this.beforeTutorial,i=await this.more.attempt(async r=>{const n=await v.jobs.searchMore({search_id:e},{signal:r});this.pendingPage=n;let o=n.results;const l=n.rank_step;if(l?.will_run&&o.length>=2&&!this.scoreOrder){this.moreLead=`Ranking ${o.length} new listing${o.length===1?"":"s"} with Claude…`;const p=new AbortController,y=setTimeout(()=>p.abort(),Ie(l)),m=AbortSignal.any?AbortSignal.any([r,p.signal]):r;try{const g=await v.jobs.rerank({search_id:e,mode:"before_show"},{signal:m}),$=re(g);$.kind==="applied"?o=Ee(o,[],g)??o:t=$.notice}catch(g){if(r.aborted)throw g;t=p.signal.aborted?fe(l.timeout_ms):`Claude’s ranking couldn’t be used (${g instanceof Error?g.message:String(g)}); showing the match-score order.`}finally{clearTimeout(y)}}return{page:n,results:o}});if(this.moreLead="",!!i&&!(this.searchId!==e||!!this.beforeTutorial!==s)){if(!i.ok){if(i.aborted){const n=this.pendingPage;n&&this.moreUserCancel&&await this.appendMore(n,n.results,""),this.pendingPage=null;return}const r=i.error;if(r instanceof _&&r.status===400&&T(r.field)){this.filterError={field:r.field??"",message:r.message};return}this.moreStale=r instanceof _&&r.status===409,this.more.error=this.moreStale?"These results are no longer the latest search: search again to load more.":`Couldn't load more results: ${r.message}`,this.requestUpdate();return}this.pendingPage=null,await this.appendMore(i.value.page,i.value.results,t)}}async appendMore(e,t,s){const i=new Set(this.rs.results.map(m=>m.id)),r=is(this.rs,this.filtered,{results:t,filtered:e.filtered});this.rs={...r.rs,dismissed:[...r.rs.dismissed,...(e.dismissed??[]).filter(m=>!r.rs.dismissed.some(g=>g.id===m.id))]},this.filtered=r.filtered,this.filteredCounts=e.filtered_counts??this.filteredCounts,this.active=e.active_filters??this.active,this.hasMore=!!e.has_more,this.fb={...this.fb,...e.feedback??{}};const n=e.new_ids??[];n.length&&this.newKind==="visit"&&(this.newIds=new Set([...this.newIds,...n]));const o=r.added.length,l=o?`Loaded ${o} more listing${o===1?"":"s"}. ${Pe({shown:this.rs.results.length,hidden:this.filtered.length})}.`:"No new listings on the next page.";f(s?`${l} ${s}`:l),s&&(this.rerank.kind==="hidden"||this.rerank.kind==="done"||this.rerank.kind==="skipped"||this.rerank.kind==="note")&&(this.rerank={kind:"note",message:s,retry:!1,fallback:!0,action:null});const p=r.added[0];if(!p){await this.focusLoadMore();return}const y=this.visible().findIndex(m=>m.id===p.id&&!i.has(m.id));y>=0&&(this.feedRequested=Math.max(this.feedRequested,y+z)),await this.updateComplete,this.renderRoot.querySelector(`#jobs-results .job-row[data-job-id="${CSS.escape(p.id)}"]`)?.focus()}async sendFeedback(e,t,s){if(s){const r=await v.feedback.record({job_id:e.id,kind:t}),n=(r.removed??[]).map(l=>String(l.kind));r.unsaved&&!n.includes("save")&&n.push("save");const o={...this.fbOf(e.id),[t]:r.id};for(const l of n)delete o[l];return this.setFb(e.id,o),n}const i=this.fbOf(e.id)[t];if(i){try{await v.feedback.undo(i)}catch(n){if(!(n instanceof _&&n.status===404))throw n}const r={...this.fbOf(e.id)};delete r[t],this.setFb(e.id,r)}return[]}async failed(e,t,s,i,r,n){const l=`${t==="save"?s?"Save":"Unsave":s?"Dismiss":"Restore"} failed: ${i instanceof Error?i.message:String(i)}`;this.setErr(e.id,{message:l,retry:n??(()=>{t==="save"?this.toggleSave(e):s?this.dismiss(e):this.restore(e)})}),this.rs.dismissed.some(p=>p.id===e.id)&&(this.showDismissed=!0),await this.focusIn(e.id,r),f(l)}async toggleSave(e,t="job-shortlist"){const s=`${e.id}:save`;if(this.fbBusy.has(s))return;const i=!this.fbOf(e.id).save;this.setBusy(s,!0),this.setErr(e.id,null);try{(await this.sendFeedback(e,"save",i)).includes("dismiss")&&(this.rs=te(this.rs,e),this.rs.dismissed.length||(this.showDismissed=!1)),this.setBusy(s,!1),await this.focusIn(e.id,t),f(i?`Saved ${e.title}`:`Removed ${e.title} from Saved`),i&&b("jobs:saved"),this.loadShortlist()}catch(r){this.setBusy(s,!1),await this.failed(e,"save",i,r,t)}}async dismiss(e,t="job-dismiss"){const s=`${e.id}:dismiss`;if(this.fbBusy.has(s))return;this.setBusy(s,!0),this.setErr(e.id,null);const i=this.visible(),r=i.findIndex(l=>l.id===e.id),n=(i[r+1]??i[r-1])?.id??null,o=this.sendFeedback(e,"dismiss",!0);this.rs=kt(this.rs,e),this.selected=new Set([...this.selected].filter(l=>l!==e.id)),this.openUndo({message:`Dismissed: ${e.title}`,id:e.id,undo:async()=>{let l;try{l=await o}catch{return}await this.restore(e,t,{resave:l.includes("save"),failFocus:"job-feedback-retry"})},away:()=>n?void this.focusIn(n,t):void this.focusSel("#jobs-results")});try{(await o).includes("save")&&this.loadShortlist(),b("jobs:dismissed")}catch(l){this.closeUndo(!1),this.rs=te(this.rs,e),await this.failed(e,"dismiss",!0,l,t)}finally{this.setBusy(s,!1)}}async restore(e,t="job-dismiss",s={}){const{resave:i=!1,failFocus:r=t}=s,n=`${e.id}:dismiss`;if(this.fbBusy.has(n))return;this.setBusy(n,!0),this.setErr(e.id,null);let o="dismiss";try{await this.sendFeedback(e,"dismiss",!1),this.rs=te(this.rs,e),this.rs.dismissed.length||(this.showDismissed=!1),this.undo?.id===e.id&&this.closeUndo(!1),i&&(o="save",await this.sendFeedback(e,"save",!0),this.loadShortlist()),this.setBusy(n,!1),await this.focusIn(e.id,t),f(`${e.title} is back in the results${i?" and in Saved":""}`),b("jobs:undone")}catch(l){this.setBusy(n,!1),o==="save"?await this.failed(e,"save",!0,l,"job-feedback-retry"):await this.failed(e,"dismiss",!1,l,r,i?()=>{this.restore(e,"job-dismiss",{resave:i})}:void 0)}}openUndo(e){this.undo=e,this.armUndo(),this.focusSel('[data-testid="feedback-undo"]'),f(`${e.message}. Undo is focused.`)}armUndo(){this.undoTimer&&clearTimeout(this.undoTimer),this.undoTimer=setTimeout(()=>{const e=this.renderRoot.querySelector(".undo-toast");this.undoHover||e&&e.contains(this.shadowRoot?.activeElement??null)?this.armUndo():this.closeUndo(!0)},Ds)}closeUndo(e){this.undoTimer&&clearTimeout(this.undoTimer),this.undoTimer=null;const t=this.undo;if(!t)return;const s=this.renderRoot.querySelector(".undo-toast"),i=!!s&&s.contains(this.shadowRoot?.activeElement??null);this.undo=null,this.undoHover=!1,i&&e&&t.away()}async build(e,t=!1){try{return await at.enqueue(jt(e),{quiet:t}),this.built=new Set(this.built).add(e.id),this.queued=new Set(this.queued).add(e.id),t||(C.show({message:`Building ${le(e)}`,variant:"info",key:`build-${e.id}`,action:{label:"Open Resumes",run:()=>location.hash="#resumes"}}),this.updateComplete.then(()=>b("jobs:build-queued"))),!0}catch(s){return C.show({message:`${le(e)}: ${s instanceof Error?s.message:String(s)}`,variant:"error",key:`build-${e.id}`}),!1}}async buildSelected(){const e=[...this.selected],t=this.rs.results.filter(i=>e.includes(i.id));let s=0;for(const i of t)await this.build(i,!0)&&(s+=1);if(this.selected=new Set,s){const i=`Queued ${s} build${s===1?"":"s"} (2 run in parallel)`;C.show({message:i,variant:"ok",key:"build-selected",action:{label:"Open Resumes",run:()=>location.hash="#resumes"}}),f(i),this.updateComplete.then(()=>b("jobs:built-selected"))}}async loadShortlist(){try{const e=await v.jobs.shortlist();this.shortlist=e.items??[],this.shortlistError=""}catch(e){if(D(e))return;this.shortlist===null&&(this.shortlistError=e instanceof Error?e.message:String(e))}}async unshortlist(e,t){t.disabled=!0,t.setAttribute("aria-busy","true");try{await v.jobs.shortlistRemove(e.id);const s={...this.fbOf(e.id)};delete s.save,this.setFb(e.id,s),await this.loadShortlist(),f(`Removed ${e.title} from Saved`)}catch(s){C.show({message:`Not removed: ${s instanceof Error?s.message:String(s)}`,variant:"error",key:`unsave-${e.id}`,action:{label:"Retry",run:()=>{this.unshortlist(e,t)}}})}finally{t.disabled=!1,t.removeAttribute("aria-busy")}}openSaveSearch(){const e=this.q.trim();if(!e){this.status="Type what you are looking for first, then save the search.",f(this.status),this.queryInput.focus();return}const t=this.location.trim();this.ssQuery={q:e,location:t||null,remote_only:this.remoteOnly},this.ssError=null,this.dialog.open||this.dialog.showModal(),this.focusSel('[data-testid="ss-interval"]')}closeSaveSearch(){this.ssBusy||(this.dialog.open&&this.dialog.close(),this.focusSel('[data-testid="jobs-save-search"]'))}onDialogKey(e){if(e.key==="Escape"){if(this.dialog.querySelector("sl-select")?.open)return;e.preventDefault(),e.stopPropagation(),this.closeSaveSearch();return}if(e.key!=="Tab")return;const t=[...this.dialog.querySelectorAll("sl-select, input, button, hud-info-tip")].filter(o=>!o.disabled&&!o.closest("[hidden]"));if(!t.length)return;const s=this.shadowRoot?.activeElement,i=s?t.indexOf(s):-1,r=t[0],n=t[t.length-1];e.shiftKey&&i<=0&&n?(e.preventDefault(),n.focus()):!e.shiftKey&&i===t.length-1&&r&&(e.preventDefault(),r.focus())}async saveSearch(e){if(e?.preventDefault(),this.ssBusy||!this.ssQuery)return;const t=this.renderRoot.querySelector('[data-testid="ss-min"]'),s=this.renderRoot.querySelector('[data-testid="ss-interval"]'),i=Number(t?.value);if(!Number.isInteger(i)||i<0||i>100){this.ssError={message:"The minimum score is a whole number from 0 to 100.",retry:!1},t?.focus();return}const r=Number(s?.value??24);this.ssBusy=!0,this.ssError=null;let n=null;try{await v.savedSearches.create({...this.ssQuery,interval_hours:r,min_score:i})}catch(l){n=l}finally{this.ssBusy=!1}if(n){n instanceof _&&n.status===409?this.ssError={message:`“${this.ssQuery.q}” is already saved. Change it in Settings → Saved searches.`,retry:!1}:this.ssError={message:`Couldn't save the search: ${n instanceof Error?n.message:String(n)}`,retry:!0},await this.focusSel(this.ssError.retry?'[data-testid="ss-retry"]':'[data-testid="ss-cancel"]');return}this.closeSaveSearch();const o=`Saved “${this.ssQuery.q}”: it runs every ${nt(r)} and the bell tells you about new matches scoring ${i}+.`;C.show({message:o,variant:"ok",key:"save-search",action:{label:"View",run:()=>location.hash="#settings-saved"}}),f(o),b("jobs:search-saved")}toggleWhy(e){const t=new Set(this.whyOpen),s=!t.has(e);s?t.add(e):t.delete(e),this.whyOpen=t;const i=this.rs.results.find(r=>r.id===e)??this.rs.dismissed.find(r=>r.id===e);s&&i?xe({kind:"job",id:i.id,label:`${i.title} at ${i.company}`}):!s&&Se.get().item?.kind==="job"&&Se.get().item?.id===e&&xe(null),s&&this.updateComplete.then(()=>b("jobs:why-opened"))}feedRows(){return[...this.renderRoot.querySelectorAll("#jobs-results .job-row")]}async onFeedKey(e){if(e.metaKey||e.ctrlKey||e.altKey)return;const t=e.composedPath()[0];if(!(t instanceof HTMLElement)||t.matches('textarea, select, [contenteditable], input:not([type="checkbox"]):not([type="radio"])'))return;if(e.key==="Enter"&&t.classList.contains("job-row")){e.preventDefault();const l=t.dataset.jobId;l&&this.toggleWhy(l);return}if(e.key!=="j"&&e.key!=="k")return;e.preventDefault();let s=this.feedRows();const i=s.findIndex(l=>l.contains(t)),r=this.visible().length;e.key==="j"&&i===s.length-1&&s.length<r&&(this.feedRequested=s.length+z,await this.updateComplete,s=this.feedRows());const n=gs(e.key,i,s.length);if(n===null)return;const o=s[n];o?.focus(),o?.scrollIntoView({block:"nearest"}),o&&b("jobs:feed-moved")}async showMore(){const e=this.feedRows().length;this.feedRequested=e+z,await this.updateComplete,this.feedRows()[e]?.focus(),f(`Showing ${this.feedRows().length} of ${this.visible().length} listings`)}async openPrefs(e,t){const s=e.composedPath()[0];this.prefsOpener=(s instanceof HTMLElement?s.closest("button, a"):null)??e.currentTarget,this.prefsChange={kind:"none"},this.prefsSavedHere=!1,this.prefsBar={dirty:!1,saving:!1,stateText:""},this.prefsOpen=!0,await this.updateComplete,await this.renderRoot.querySelector("hud-drawer")?.updateComplete;const i=this.renderRoot.querySelector("hud-jobs-prefs");t?await i?.focusField(t):await i?.focusFirst(),b("jobs:prefs-opened")}onLeave(){this.searchError=null,this.closePrefs(!0),this.dialog?.open&&this.dialog.close()}closePrefs(e=!1){if(!this.prefsOpen)return;const t=this.renderRoot.querySelector("hud-jobs-prefs")?.takeDraft();if(t!==void 0&&(this.prefsDraft=t),this.prefsOpen=!1,e)return;this.prefsDraft&&f("Preferences closed with unsaved changes. They are kept: open Preferences to save or discard them.");const s=this.prefsOpener;this.updateComplete.then(()=>{((s?.isConnected?s:this.renderRoot.querySelector('[data-testid="jobs-rank-with-claude"]'))??this.renderRoot.querySelector('[data-testid="jobs-prefs-open"]'))?.focus(),b("jobs:prefs-closed")})}snapshot(){return{results:this.rs.stage3.map(e=>e.id),hidden:this.filtered.map(e=>e.listing.id)}}async prefsSaved(){const e=this.lastQuery;if(!e||!this.searched){this.prefsChange={kind:"done",text:"Saved. Search to see listings ranked with these preferences."},await this.updateComplete,b("jobs:prefs-saved");return}const t=this.snapshot();if(this.prefsChange={kind:"busy",started:Date.now()},this.now=Date.now(),!await this.search(void 0,e)){this.prefsChange={kind:"error",text:`Saved, but the search did not run again: ${this.status}`},f(this.prefsChange.text),await this.focusPrefs('[data-testid="jobs-prefs-retry"]');return}const i=$s(ks(t,this.snapshot()));this.prefsChange={kind:"done",text:i},this.rerankCtrl||(this.prefsLead=`Preferences saved: ${i}. `,this.status=`${this.prefsLead}${this.status}`),f(`Preferences saved: ${i}`),await this.focusPrefs('[data-testid="jobs-prefs-results"]'),b("jobs:prefs-saved")}dropPrefsLead(){const e=this.prefsLead;this.prefsLead=null,e&&this.status.startsWith(e)&&(this.status=this.status.slice(e.length))}async focusPrefs(e){await this.updateComplete,this.renderRoot.querySelector(e)?.focus()}async offerAnsweredBy(e){if(this.offerAnswered=!0,e==="on"){this.rerankInfo&&(this.rerankInfo={...this.rerankInfo,enabled:!0}),this.loadPrefs();return}this.offerShow=!1,await this.focusSel("#h-results")}renderPrefsChange(){const e=this.prefsChange;if(e.kind==="none")return a`<div class="prefs-change" data-testid="jobs-prefs-change" role="status" hidden></div>`;if(e.kind==="busy"){const t=Math.floor((this.now-e.started)/1e3);return a`<div class="prefs-change" data-testid="jobs-prefs-change" role="status" aria-busy="true">
        <span class="spin" aria-hidden="true"></span><span>Updating the results with your new preferences… </span><span class="elapsed">${t}s</span>
        <button type="button" class="btn sm" data-testid="jobs-prefs-cancel" @click=${()=>this.cancelSearch()}>Cancel</button>
      </div>`}return e.kind==="error"?a`<div class="prefs-change err" data-testid="jobs-prefs-change" role="status">
        <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${e.text}</span>
        <button type="button" class="btn sm" data-testid="jobs-prefs-retry" @click=${()=>{this.prefsSaved()}}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>
      </div>`:a`<div class="prefs-change" data-testid="jobs-prefs-change" role="status">
      <sl-icon name="check2" aria-hidden="true"></sl-icon><span>${e.text}</span>
      ${this.searched?a`<button type="button" class="btn sm" data-testid="jobs-prefs-results" data-tutorial="jobs-prefs-results" @click=${()=>this.closePrefs()}>Show results</button>`:d}
    </div>`}prefsForm(){return this.renderRoot.querySelector("hud-jobs-prefs")}renderPrefsFoot(){const e=this.prefsBar,t=e.saving||this.prefsSavedHere&&!e.dirty;return a`<div slot="footer" class="prefs-foot" data-testid="jobs-prefs-foot">
      <span class="prefs-state ${e.dirty?"dirty":""}" data-testid="prefs-state" role="status" ?hidden=${t}>${e.stateText}</span>
      <button type="button" class="btn ghost" data-testid="prefs-discard" data-tutorial="prefs-discard" ?disabled=${!e.dirty||e.saving} @click=${()=>this.prefsForm()?.discard()}>
        <span class="bar-long">Discard changes</span><span class="bar-short">Discard</span>
      </button>
      <button type="button" class="btn primary" data-testid="prefs-save" data-tutorial="prefs-save" aria-busy=${e.saving?"true":"false"} ?disabled=${!e.dirty||e.saving} @click=${()=>{this.prefsForm()?.save()}}>
        ${e.saving?a`<span class="spin" aria-hidden="true"></span>Saving…`:a`<span class="bar-long">Save preferences</span><span class="bar-short">Save</span>`}
      </button>
    </div>`}renderPrefsDrawer(){return a`<hud-drawer label="Preferences" .anchor=${"jobs-prefs"} .open=${this.prefsOpen} @hud-drawer-close=${e=>this.closePrefs(e.detail?.reason==="hidden")}>
      <div data-testid="jobs-prefs-drawer">
        <hud-coach-inline></hud-coach-inline>
        <p class="hint">
          Hard filters and ranking weights for every search.<hud-info-tip
            in-modal
            label="About Preferences"
            text="Hard filters and ranking weights for every search. Save applies them to these results at once; Settings → Preferences has the same form, plus Learning."
          ></hud-info-tip>
        </p>
        ${this.renderPrefsChange()}
        ${this.prefsOpen?a`<hud-jobs-prefs
              .restore=${this.prefsDraft}
              @prefs-state=${e=>this.prefsBar=e.detail}
              @hud-prefs-saved=${()=>{this.prefsSavedHere=!0,this.prefsSaved()}}
            ></hud-jobs-prefs>`:d}
      </div>
      ${this.prefsOpen?this.renderPrefsFoot():d}
    </hud-drawer>`}toggleHidden(){this.showHidden=!this.showHidden,this.showHidden&&this.updateComplete.then(()=>b("jobs:hidden-shown"))}toggleDismissed(){this.showDismissed=!this.showDismissed,this.showDismissed&&this.updateComplete.then(()=>b("jobs:dismissed-shown"))}demoLink(e,t){e.preventDefault();const s=`${t.name} is a demo link from the tutorial, so it is not opened. With your own search, it opens that portal's search in a new tab.`;C.show({message:s,variant:"info",key:"jobs-demo-link"}),f(s)}visible(){const e=St(this.rs.results,this.sort);return this.newOnly&&this.newKind==="visit"?e.filter(t=>this.newIds.has(t.id)):e}newCount(){return this.newKind==="visit"?this.rs.results.filter(e=>this.newIds.has(e.id)).length:0}async markAllSeen(){if(!this.seenBusy){this.seenBusy=!0;try{await v.jobsIndex.visitSeen(),this.newIds=new Set,this.newOnly=!1,f("All listings marked as seen.")}catch(e){C.show({message:`Couldn't mark them seen: ${e instanceof Error?e.message:String(e)}`,variant:"error",key:"jobs-seen",action:{label:"Retry",run:()=>{this.markAllSeen()}}})}finally{this.seenBusy=!1}}}renderNewChip(){const e=this.newCount();return e?a`<span class="new-chip">
      <button type="button" class="btn sm ${this.newOnly?"info solid":"info"}" data-testid="jobs-new-only" aria-pressed=${this.newOnly?"true":"false"} @click=${()=>this.newOnly=!this.newOnly}>${vt(e)}</button>
      <button type="button" class="link-btn" data-testid="jobs-mark-seen" ?disabled=${this.seenBusy} aria-busy=${this.seenBusy?"true":"false"} @click=${()=>{this.markAllSeen()}}>${this.seenBusy?"Marking…":"Mark all seen"}</button>
    </span>`:d}renderAttribution(e){const t=yt[e.source??""];return t?a` · <a class="attribution" data-testid="job-attribution" href=${t.url} target="_blank" rel="noopener noreferrer">${t.text}</a>`:d}onIndexRefreshed(){this.lastQuery&&!this.shownRun&&!P.active.get()&&(this.indexFresh=!0)}renderIndexFresh(){return!this.indexFresh||!this.lastQuery||this.searching?d:a`<p class="index-fresh" data-testid="jobs-index-fresh" role="status">
      The job index was refreshed.
      <button type="button" class="btn sm info" data-testid="jobs-index-fresh-show" @click=${()=>{this.indexFresh=!1,this.lastQuery&&this.search(void 0,this.lastQuery)}}><sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Show new results</button>
    </p>`}renderRow(e,t={}){const s=Math.round(e.fit??0),i=!!t.shortlist,r=i?null:Dt(e,this.whyOpen.has(e.id),oe(e.id),()=>this.toggleWhy(e.id)),n=i?"":ws(e),o=!i&&e.explanation?.ranking==="learned",l=[e.company,e.location||(e.remote?"Remote":""),qe(e.source,this.names),Oe(e.posted)].filter(Boolean).join(" · "),p=this.fbOf(e.id),y=i?void 0:this.fbErr.get(e.id),m=this.fbBusy.has(`${e.id}:save`),g=!!p.dismiss,$=this.built.has(e.id),w=e.signals??0,S=`jt-${oe(e.id)}${i?"-s":""}`,N=a`<span id=${S} class="jt-text">${e.title}</span>`,ye=p.save?"Saved (more like this): records a Save. Press again to take it back and remove it from Saved":"Save (more like this): records a Save, so the ranking learns you want listings like this one, and keeps it in Saved",we=g?"Dismissed (less like this): records a Dismiss. Press to show it in the results again":"Dismiss (less like this): records a Dismiss, so the ranking learns to rank listings like this lower, and hides it (Undo right after)",ke=G(e.url)?a`<a
          class="jt-link"
          data-testid="job-title-link"
          href=${e.url??""}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="${e.title}, opens the listing in a new tab"
          >${N}<sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon
        ></a>`:N;return a`<article class="job-row ${$?"done":""} ${i?"no-select":""}" data-job-id=${e.id} tabindex=${i?d:"-1"} aria-labelledby=${S}>
      ${i?d:a`<label class="check-row sel"><input
            type="checkbox"
            class="check"
            aria-label="Select ${e.title}"
            data-tutorial="job-select"
            .checked=${this.selected.has(e.id)}
            @change=${H=>{const Z=new Set(this.selected),$e=H.target.checked;$e?Z.add(e.id):Z.delete(e.id),this.selected=Z,$e&&this.updateComplete.then(()=>b("jobs:selected"))}}
          /></label>`}
      <div>
        <div class="jt">${i?a`<sl-tooltip trigger="hover" content=${e.title} hoist>${ke}</sl-tooltip>`:ke}${e.tutorial?a`${ot("Demo listing from the tutorial: not a real job","job-tutorial-chip")}`:d}${!i&&this.newIds.has(e.id)?a`<sl-badge variant="primary" pill data-testid="job-new" title=${this.newKind==="visit"?"New since your last visit":"New since the last run of this saved search"}>New</sl-badge>`:d}${o?a`<sl-tooltip trigger="hover" content="Ranked by the model learned from your feedback (Save, Dismiss and status changes)" hoist><span class="learned-tag" data-testid="job-learned">Learned taste</span></sl-tooltip>`:d}</div>
        <div class="jm">${l}${this.renderAttribution(e)}</div>
        ${i?d:this.renderAlsoOn(e)}
        ${n?a`<div class="why-line" data-testid="job-why-line">${n}</div>`:d}
        ${e.rerank&&!i?a`<sl-tooltip trigger="hover" content=${e.rerank.reason} hoist
              ><span class="rr" data-testid="job-reranked" data-tutorial="job-reranked"
                ><sl-icon name="stars" aria-hidden="true"></sl-icon>${e.rerank.from===e.rerank.to?"Reranked by Claude":`Reranked by Claude · was #${e.rerank.from}`}<span class="sr">: ${e.rerank.reason}</span></span
              ></sl-tooltip
            >`:d}
      </div>
      <sl-tooltip
        trigger="hover"
        hoist
        content="Match score ${s} out of 100: skills, must-haves, level, title, location, recency, watchlist and source, weighted by your preferences (it names ${w} known skill${w===1?"":"s"})"
        ><div
          class="fit ${_t(s)}"
          data-tutorial=${i?d:"job-fit"}
          data-testid="job-fit"
          aria-label="Match score ${s} out of 100"
        >${s}</div></sl-tooltip
      >
      ${(e.matched??[]).length?a`<div class="skills full" data-testid="job-skills" aria-label="Skills you match">${(e.matched??[]).slice(0,6).map(H=>a`<hud-chip tone="ok" class="chip">${H}</hud-chip>`)}</div>`:d}
      <div class="acts full">
        <button
          type="button"
          class="btn sm cta"
          data-testid="job-build"
          data-tutorial=${i?d:"job-build"}
          ?disabled=${this.queued.has(e.id)}
          @click=${()=>{this.build(e)}}
        >
          <sl-icon name="hammer" aria-hidden="true"></sl-icon>${this.queued.has(e.id)?"Queued":$?"Build again":"Build resume"}
        </button>
        ${i?a`<button type="button" class="btn sm ghost danger" data-testid="job-unshortlist" @click=${H=>{this.unshortlist(e,H.currentTarget)}}>
              <sl-icon name="x-lg" aria-hidden="true"></sl-icon>Remove
            </button>`:a`<span class="fb-group" role="group" aria-label="Feedback on ${e.title}"
                ><sl-tooltip trigger="hover" content=${ye} hoist
                  ><button
                    type="button"
                    class="btn sm"
                    data-testid="job-shortlist"
                    data-tutorial="job-save"
                    aria-pressed=${p.save?"true":"false"}
                    aria-busy=${m?"true":"false"}
                    aria-disabled=${m?"true":"false"}
                    aria-describedby="${S}-save-d"
                    @click=${()=>{m||this.toggleSave(e)}}
                  ><sl-icon name=${p.save?"star-fill":"star"} aria-hidden="true"></sl-icon>Save</button></sl-tooltip
                ><sl-tooltip trigger="hover" content=${we} hoist
                  ><button
                    type="button"
                    class="btn sm dismiss"
                    data-testid="job-dismiss"
                    data-tutorial=${g?"job-restore":"job-dismiss"}
                    aria-pressed=${g?"true":"false"}
                    aria-describedby="${S}-dismiss-d"
                    @click=${()=>{g?this.restore(e):this.dismiss(e)}}
                  ><sl-icon name=${g?"arrow-counterclockwise":"hand-thumbs-down"} aria-hidden="true"></sl-icon>${g?"Restore":"Dismiss"}</button></sl-tooltip
                ><span hidden id="${S}-save-d">${ye}</span><span hidden id="${S}-dismiss-d">${we}</span></span
              >${r?r.toggle:d}`}
      </div>
      ${y?a`<div class="fb-err full" role="alert" data-testid="job-feedback-error">
            <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${y.message}</span>
            <button
              type="button"
              class="btn sm"
              data-testid="job-feedback-retry"
              @click=${()=>{this.setErr(e.id,null),y.retry()}}
            ><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>
          </div>`:d}
      ${r?a`<div class="full">${r.panel}</div>`:d}
      ${i?d:this.renderEligibility(e)}
      ${(e.notes??[]).length?a`<div class="jnotes full" data-testid="job-notes" title="Your preferences could not check these, so the listing is shown">Not checked: ${(e.notes??[]).join(" · ")}</div>`:d}
      ${e.description?a`<details class="desc disclosure full"><summary>Description</summary><div>${e.description}</div></details>`:d}
    </article>`}renderAlsoOn(e){const t=ts(e.also_on,this.names);return t.length?a`<div class="also-on" data-testid="job-also-on">Also on: ${t.map((s,i)=>a`${i?", ":""}${s.url?a`<a href=${s.url} target="_blank" rel="noopener noreferrer">${s.label}<span class="sr"> (opens in a new tab)</span></a>`:a`<span>${s.label}</span>`}`)}</div>`:d}renderEligibility(e){const t=e.eligibility;if(!t||t.verdict!=="check")return d;const s=this.eligOpen.has(e.id),i=`elig-${oe(e.id)}`,r=ss(t);return a`<div class="elig full">
      <button
        type="button"
        class="elig-chip"
        data-testid="job-eligibility-chip"
        data-tutorial="job-eligibility-chip"
        aria-expanded=${s?"true":"false"}
        aria-controls=${i}
        @click=${()=>{const n=new Set(this.eligOpen);s?n.delete(e.id):n.add(e.id),this.eligOpen=n,s||this.updateComplete.then(()=>b("jobs:eligibility-opened"))}}
      ><sl-icon name="geo-alt" aria-hidden="true"></sl-icon>Check eligibility<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon></button>
      <div class="elig-details" id=${i} data-testid="job-eligibility-details" ?hidden=${!s}>
        <p>${r.quote}</p>
        <p class="hint">${r.note}</p>
      </div>
    </div>`}renderHiddenRow(e){const t=e.listing,s=[t.company,t.location||(t.remote?"Remote":""),qe(t.source,this.names),Oe(t.posted)].filter(Boolean).join(" · ");return a`<div class="job-row no-select" data-job-id=${t.id}>
      <div class="full"><div class="jt">${t.title}</div><div class="jm">${s}</div></div>
      <div class="reasons full" data-testid="job-hidden-reason" data-tutorial="job-hidden-reason">
        <span class="sr">Hidden because: </span>${(e.reasons??[]).map(i=>a`<hud-chip tone="warn" title="Filter: ${Ke[i.filter]??i.filter}">${i.message}</hud-chip>`)}
      </div>
      ${G(t.url)?a`<div class="acts full"><a class="btn sm ghost info" href=${t.url??""} target="_blank" rel="noopener noreferrer"><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open listing<span class="sr"> (opens in a new tab)</span></a></div>`:d}
    </div>`}renderFilteredBar(){const e=this.filtered.length,t=this.rs.dismissed.length;return!e&&!t?a`<div class="filtered" data-testid="jobs-filtered" hidden></div>`:a`<div class="filtered" data-testid="jobs-filtered">
      ${e?a`<button
              type="button"
              class="btn sm"
              data-testid="jobs-show-hidden"
              data-tutorial="jobs-show-hidden"
              aria-controls="jobs-hidden"
              aria-expanded=${this.showHidden?"true":"false"}
              @click=${()=>this.toggleHidden()}
            >Hidden <sl-badge variant="neutral" pill>${e}</sl-badge><sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon></button>`:d}
      ${t?a`<button
              type="button"
              class="btn sm"
              data-testid="jobs-show-dismissed"
              data-tutorial="jobs-show-dismissed"
              aria-controls="jobs-dismissed"
              aria-expanded=${this.showDismissed?"true":"false"}
              @click=${()=>this.toggleDismissed()}
            >${this.showDismissed?"Hide dismissed":"Show dismissed"}<sl-badge variant="neutral" pill>${t}</sl-badge><sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon></button>`:d}
      ${e?a`<button type="button" class="btn sm ghost" data-testid="jobs-filtered-edit" aria-haspopup="dialog" @click=${s=>{this.openPrefs(s)}}>
              <sl-icon name="sliders" aria-hidden="true"></sl-icon>Edit preferences
            </button>
            <span class="filtered-counts">${e} hidden by your preferences (${$t(this.filteredCounts)})</span>`:d}
    </div>`}isStale(){return(!!this.searchError||this.searching)&&!!this.lastQuery&&this.rs.results.length>0}renderSearching(){const e=Math.max(0,Math.floor((this.now-this.searchStarted)/1e3));return a`<div class="searching" data-testid="jobs-searching">
      <div class="searching-head"><span class="spin" aria-hidden="true"></span>Searching your job portals and watchlist…<span class="elapsed" data-testid="jobs-searching-elapsed">${e}s</span></div>
      ${e*1e3>=Et?a`<p class="slow" data-testid="jobs-slow">
            Some job sites are slow; the search stops after ${K/1e3} s.<hud-info-tip
              label="About slow searches"
              text="Some job sites are slow to answer. The search stops on its own after ${K/1e3} s; Cancel stops it now."
            ></hud-info-tip>
          </p>`:d}
      ${[0,1,2].map(()=>a`<div class="skel" aria-hidden="true"><span></span><span></span></div>`)}
    </div>`}renderSearchError(){const e=this.searchError;return e?a`<hud-error
      variant="banner"
      data-testid="jobs-error"
      heading="Couldn't search for “${e.query.q}”"
      message=${e.message}
      @hud-retry=${()=>{this.search(void 0,e.query)}}
      @hud-dismiss=${()=>this.searchError=null}
    ></hud-error>`:d}renderResults(){const e=this.visible();if(this.rerank.kind==="step"&&!this.searching)return this.renderStep(this.rerank);if(this.searching&&!e.length)return this.renderSearching();if(!this.searched)return this.indexEmpty&&!P.active.get()?this.renderStart():a`<div class="empty">Search to see listings ranked by match score.</div>`;if(!e.length&&this.filtered.length)return this.renderAllHidden();if(!e.length&&this.rs.dismissed.length)return a`<div class="empty">You dismissed every listing from this search. Show dismissed above to bring one back, or search for something else.</div>`;if(!e.length)return this.renderNoMatches();const t=e.slice(0,Ne(e.length,this.feedRequested)).map(i=>this.renderRow(i)),s=this.isStale()?a`<p class="stale-note" data-testid="jobs-stale">Showing the results of the previous search (“${this.lastQuery?.q??""}”).</p>`:d;return a`${this.searching?this.renderSearching():d}${s}${t}`}renderStart(){const e=()=>this.renderRoot.querySelector("hud-index-status");return a`<hud-state data-testid="jobs-empty-start" heading=${X.jobs.heading} message=${X.jobs.message}>
      <span slot="action" class="start-actions">
        <hud-busy-button
          data-testid="index-build"
          variant="secondary"
          icon="database-add"
          cancellable
          label=${X.jobs.build}
          busy-label="Starting…"
          .action=${t=>e()?.build(t)??Promise.resolve()}
        ></hud-busy-button>
        <span class="hint">About 5 minutes</span><hud-info-tip label="About the job index" text=${Rs}></hud-info-tip>
      </span>
    </hud-state>`}renderAllHidden(){const e=Kt(this.filtered,this.filteredCounts),t=this.searching||this.refiltering;return a`<div class="empty all-hidden" data-testid="jobs-all-hidden">
      <p class="ah-h">
        <strong>${Yt(Math.max(this.filtered.length,...e.map(s=>s.hidden)))}</strong><hud-info-tip
          label="About hidden listings"
          text="Your filters hid every listing this search found. Turn one off for this search only (your saved preferences stay as they are), show the hidden listings with the reason each was hidden, or change your preferences for good."
        ></hud-info-tip>
      </p>
      <ul class="ah-list" aria-label="Filters that hid listings">
        ${e.map(s=>a`<li class="ah-row" data-testid="jobs-all-hidden-${s.kind}" data-kind=${s.kind}>
            <span class="ah-name">${s.label} · ${s.hidden} hidden</span>
            ${s.alone?a`<span class="ah-alone">${s.alone} shown if turned off</span>`:d}
            ${s.off?a`<button
                  type="button"
                  class="btn sm"
                  aria-label="Turn off ${s.label} for this search"
                  aria-disabled=${t?"true":"false"}
                  aria-busy=${t&&this.turningOff===s.kind?"true":"false"}
                  @click=${()=>{t||this.turnOff(s)}}
                >
                  ${t&&this.turningOff===s.kind?a`<span class="spin" aria-hidden="true"></span>`:a`<sl-icon name="funnel" aria-hidden="true"></sl-icon>`}Turn off for this search
                </button>`:d}
          </li>`)}
      </ul>
      ${this.renderDidYouMean(!0)}
      <div class="actions">
        <button type="button" class="btn sm" data-testid="jobs-all-hidden-show" aria-controls="jobs-hidden" @click=${()=>{this.showAllHidden()}}>
          <sl-icon name="eye" aria-hidden="true"></sl-icon>Show hidden listings
        </button>
        <button type="button" class="btn sm ghost" data-testid="jobs-all-hidden-edit" aria-haspopup="dialog" @click=${s=>{this.openPrefs(s)}}>
          <sl-icon name="sliders" aria-hidden="true"></sl-icon>Edit preferences
        </button>
      </div>
    </div>`}async turnOff(e){if(!e.off)return;this.turningOff=e.kind,this.onFilters({filters:{...this.quick,...e.off},cause:"set",kind:e.kind}),this.refilterDebounce.cancel();let t=!1;try{t=await this.refilter()}finally{this.turningOff=null}t&&await this.focusSel("#h-results")}async showAllHidden(){this.showHidden||this.toggleHidden(),await this.updateComplete;const e=this.renderRoot.querySelector("#jobs-hidden .sub");e?.focus(),e?.scrollIntoView({block:"nearest"})}renderNoMatches(){const e=this.lastQuery;return a`<div class="empty" data-testid="jobs-empty">
      <div>${qt(this.sourceErrors,this.names)}</div>
      ${this.renderDidYouMean()}
      <div class="actions">
        ${this.sourceErrors.length&&e?a`<button type="button" class="btn sm" data-testid="jobs-empty-retry" @click=${()=>{this.search(void 0,e)}}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>`:d}
        <button type="button" class="btn sm" data-testid="jobs-empty-edit" @click=${()=>{this.queryInput.focus(),this.queryInput.select()}}><sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit search</button>
      </div>
    </div>`}renderFeedMore(){const e=this.visible().length,t=Ne(e,this.feedRequested);if(t>=e)return a`<div class="feed-more" data-testid="jobs-feed-more" hidden></div>`;const s=Math.min(z,e-t);return a`<div class="feed-more" data-testid="jobs-feed-more">
      <span role="status">Showing ${t} of ${e}</span>
      <button type="button" class="btn sm" @click=${()=>{this.showMore()}}><sl-icon name="chevron-down" aria-hidden="true"></sl-icon>Show ${s} more</button>
    </div>`}renderRerank(){const e=this.rerank,t=e.kind==="hidden"||e.kind==="step";let s=d,i=!1;if(e.kind==="busy"){const r=Math.floor((this.now-e.started)/1e3);s=a`<span class="spin" aria-hidden="true"></span><span class="msg">Ranking the top ${e.n} with Claude… <span class="elapsed" aria-hidden="true">${r}s</span></span
        ><span class="end"><button type="button" class="btn sm" data-testid="jobs-rerank-cancel" data-tutorial="jobs-rerank-cancel" @click=${()=>this.cancelRerank()}>Cancel</button></span
        ><span class="hint">The match-score order is shown meanwhile.</span>`}else if(e.kind==="done")s=a`<sl-icon name="stars" aria-hidden="true"></sl-icon><span class="msg">${e.message}</span
        ><span class="end">${e.usage?a`<span class="elapsed">${e.usage}</span>`:d}<button type="button" class="btn sm ghost" data-testid="jobs-rerank-undo" data-tutorial="jobs-rerank-undo" @click=${()=>this.undoRerank(e)}>Use match-score order</button></span>`;else if(e.kind==="stage3")s=a`<span class="msg">Showing the match-score order.</span
        ><span class="end"><button type="button" class="btn sm ghost" data-testid="jobs-rerank-redo" @click=${()=>this.redoRerank(e)}>Use Claude’s order</button></span>`;else if(e.kind==="skipped"){const r=Me();s=a`<span class="msg">${r.note}</span
        ><span class="end">${ee(this.ai.value)===!1?a`<hud-ai-needed variant="ai" size="sm" icon="stars" label=${r.action} button-testid="jobs-rank-with-claude"></hud-ai-needed>`:a`<button type="button" class="btn sm ai" data-testid="jobs-rank-with-claude" data-tutorial="jobs-rank-with-claude" @click=${()=>{this.runRerank()}}><sl-icon name="stars" aria-hidden="true"></sl-icon>${r.action}</button>`}</span>`}else if(e.kind==="unranked")s=a`<sl-icon name="info-circle" aria-hidden="true"></sl-icon><span class="msg">${es(e.n)}.</span
        ><span class="end">${ee(this.ai.value)===!1?a`<hud-ai-needed variant="ai" size="sm" icon="stars" label=${Le(e.n)} button-testid="jobs-rank-more"></hud-ai-needed>`:a`<button type="button" class="btn sm ai" data-testid="jobs-rank-more" @click=${()=>{this.runRerank()}}><sl-icon name="stars" aria-hidden="true"></sl-icon>${Le(e.n)}</button>`}</span>`;else if(e.kind==="note"){i=!0;const r=e.fallback?"jobs-rank-retry":"jobs-rerank-retry",n=e.action==="limit"||e.status==="cap_reached",o=e.retry&&!n&&ee(this.ai.value)===!1,l=(e.action==="connect"||e.status==="unavailable")&&!o,p=e.fallback?"Retry ranking":"Retry";s=a`<sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>${e.fallback?a`<span class="msg" data-testid="jobs-rank-notice">${e.message}</span>`:a`<span class="msg">${e.message}</span>`}<span class="end">${e.retry&&!n?o?a`<hud-ai-needed size="sm" icon="arrow-clockwise" label=${p} button-testid=${r}></hud-ai-needed>`:a`<button type="button" class="btn sm" data-testid=${r} @click=${()=>{this.runRerank()}}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>${p}</button>`:d}${n?a`<button type="button" class="link-btn" data-testid="jobs-rerank-limit" aria-haspopup="dialog" @click=${y=>{this.openPrefs(y)}}>Raise the limit in Preferences</button>`:d}${l?a`<a href=${_e}>${Ce}</a>`:d}</span>`}else e.kind==="offline"&&(i=!0,s=a`<span class="msg">Claude ranking is on, but AI is off, so the match-score order is shown.</span><span class="end"><a href=${_e}>${Ce}</a></span>`);return a`<div
      id="jobs-rerank"
      class="note-bar ${i?"warn":""}"
      data-testid="jobs-rerank"
      data-tutorial-busy=${e.kind==="busy"?"Reranking the results…":d}
      tabindex="-1"
      ?hidden=${t}
    >${s}</div>`}renderStep(e){return a`<hud-rank-step
      .plan=${e.plan}
      .found=${e.found}
      .started=${e.started}
      @rank-skip=${()=>{this.skipStep()}}
      @rank-prefs=${async t=>{await this.skipStep(),await this.openPrefs(t,"rerank")}}
    ></hud-rank-step>`}hintsId(){return Fe(this.parsed).length?"jobs-query-hints":this.searched?null:"jobs-query-tip"}renderHints(){const e=this.hintsId();if(!e)return d;const t=a`<sl-icon name="info-circle" aria-hidden="true"></sl-icon>`;return e==="jobs-query-hints"?a`<p class="qhints" id=${e} data-testid=${e}>${t}<span>This search reads as: ${Fe(this.parsed).join(" · ")}</span></p>`:a`<p class="qhints" id=${e} data-testid=${e}>${t}<span>Tip: “quotes” for an exact phrase, -word to leave a word out, OR between words for either.</span></p>`}renderDidYouMean(e=!1){const t=e?this.didYouMean.filter(s=>!s.filters_patch):this.didYouMean;return t.length?a`<div class="dym" data-testid="jobs-did-you-mean" role="group" aria-label="Did you mean">
      <span class="dym-h">Did you mean:</span>
      ${t.map(s=>{const i=this.searching||this.refiltering;return a`<button
          type="button"
          class="btn sm"
          aria-disabled=${i?"true":"false"}
          aria-busy=${i&&this.dymPressed===s?"true":"false"}
          @click=${()=>{i||this.useSuggestion(s)}}
        >
          ${i&&this.dymPressed===s?a`<span class="spin" aria-hidden="true"></span>`:a`<sl-icon name=${s.filters_patch?"funnel":"search"} aria-hidden="true"></sl-icon>`}${rs(s)}
        </button>`})}
    </div>`:d}renderRegionsHint(){const e=this.active.some(s=>s.kind==="eligibility"),t=this.searched?ns(this.regionsInUse,e,this.regionLabel):"";return t?a`<p class="hint info regions-hint" data-testid="jobs-regions-notice">
        <sl-icon name="geo-alt" aria-hidden="true"></sl-icon><span>${t}</span>
        <button type="button" class="link-btn" aria-haspopup="dialog" aria-label="Change where you can work" @click=${s=>{this.openPrefs(s,"regions")}}>Change</button>
      </p>`:as(this.rs.results,this.savedPrefs,this.inferred)?a`<p class="hint regions-hint" data-testid="jobs-regions-hint">
      <sl-icon name="geo-alt" aria-hidden="true"></sl-icon><span><button type="button" class="link-btn" aria-haspopup="dialog" @click=${s=>{this.openPrefs(s,"regions")}}>Add where you can work in Preferences</button> to hide jobs you can't apply to.</span>
    </p>`:d}renderRefilterError(){const e=this.refilterError;return e?a`<div class="fb-err refilter-err" role="alert" data-testid="jobs-refilter-error">
      <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${e.message}</span>
      ${e.stale?d:a`<button type="button" class="btn sm" @click=${()=>{this.cancelMore(),this.refilter()}}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>`}
    </div>`:d}renderLoadMore(){if(!this.searched||this.rerank.kind==="step"||!this.rs.results.length&&!this.filtered.length)return d;const e=Pe({shown:this.rs.results.length,hidden:this.filtered.length}),t=this.more.busy;return a`<div class="load-more" data-testid="jobs-load-more-wrap">
      <span class="counts" data-testid="jobs-totals">${e}</span>
      ${this.hasMore||t||this.more.error?a`${We(this.more,{testid:"jobs-load-more",tutorial:"jobs-load-more",label:"Load more results",busyLabel:this.moreLead||"Loading more results…",icon:"arrow-down",size:"sm",cancellable:!1,retry:!1,disabled:!this.hasMore&&!t||this.refiltering,title:this.refiltering?"Wait until the filters are applied":void 0,onRun:()=>this.loadMore()})}${t?a`<button type="button" class="btn ghost sm" data-testid="jobs-load-more-cancel" aria-label="Cancel Load more results" @click=${()=>this.userCancelMore()}>Cancel</button>`:d}${!t&&this.more.error&&!this.moreStale?a`<button type="button" class="btn sm" data-testid="jobs-load-more-retry" @click=${()=>{this.loadMore(),this.focusLoadMore()}}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>`:d}`:d}
    </div>`}renderAlso(){const e=this.also;if(!e.length)return a`<nav class="also" data-testid="jobs-also" aria-label="Also search on" hidden></nav>`;const t=e.filter(n=>G(n.url)),s=t.filter(n=>n.access==="search"),i=t.filter(n=>n.access!=="search"),r=n=>a`<a
        href=${n.url}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="jobs-also-link"
        data-portal-id=${n.id}
        title=${n.tutorial?"Demo link from the tutorial: it is not opened":d}
        @click=${n.tutorial?o=>this.demoLink(o,n):d}
        >${n.name}<sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon><span class="sr">${n.tutorial?" (demo link, not opened)":" (opens in a new tab)"}</span></a
      >`;return a`<nav class="also" data-testid="jobs-also" data-tutorial="jobs-also" aria-label="Also search on">
      <span class="label">${s.length?"Also search on…":"Also browse…"}</span>
      ${s.map(r)}
      <a href="#settings-sources" data-testid="jobs-also-choose" data-tutorial="jobs-also-choose">Choose portals</a>
      ${i.length?a`<details class="disclosure" @toggle=${n=>{n.currentTarget.open&&b("jobs:also-expanded")}}><summary data-testid="jobs-also-more" data-tutorial="jobs-also-more">${i.length} more portal${i.length===1?"":"s"} to browse</summary><div class="also-more">${i.map(r)}</div></details>`:d}
    </nav>`}renderShortlist(){const e=this.shortlist;let t;return e===null&&this.shortlistError?t=a`<hud-error variant="banner" no-dismiss heading="Couldn't load Saved" message=${this.shortlistError} @hud-retry=${()=>{this.loadShortlist()}}></hud-error>`:e===null?t=a`<div class="empty" aria-busy="true">Loading Saved…</div>`:e.length?t=e.map(s=>this.renderRow(s,{shortlist:!0})):t=a`<div class="empty">Press Save on a result to keep it here.
        <div class="actions"><button type="button" class="btn sm" @click=${()=>this.queryInput.focus()}><sl-icon name="search" aria-hidden="true"></sl-icon>Search jobs</button></div></div>`,a`<section class="panel" aria-labelledby="h-saved">
      <header class="panel-head"><h2 class="panel-title" id="h-saved">Saved${e?.length?a` <sl-badge variant="neutral" pill>${e.length}</sl-badge>`:d}</h2></header>
      <div data-testid="jobs-shortlist">${t}</div>
    </section>`}renderDialog(){const e=this.ssQuery,t=e?[`“${e.q}”`,e.location??"",e.remote_only?"remote only":""].filter(Boolean).join(" · "):"";return a`<dialog
      class="dlg"
      data-testid="save-search-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ss-title"
      aria-describedby="ss-desc"
      @keydown=${s=>this.onDialogKey(s)}
      @cancel=${s=>{s.preventDefault(),this.closeSaveSearch()}}
    >
      <form novalidate autocomplete="off" @submit=${s=>{this.saveSearch(s)}}>
        <header class="dlg-head">
          <h2 class="dlg-title" id="ss-title">Save this search</h2>
          <button type="button" class="btn ghost icon-only sm dlg-close" data-testid="ss-close" aria-label="Close Save this search" title="Close" @click=${()=>this.closeSaveSearch()}>
            <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
          </button>
        </header>
        <div class="dlg-body">
          <hud-coach-inline></hud-coach-inline>
          <p class="q" data-testid="ss-query">${t}</p>
          <p class="hint" id="ss-desc">
            It runs on its own; only the search words are sent.<hud-info-tip
              in-modal
              label="About saved searches"
              text="It runs on its own on the schedule below and the bell tells you about new listings that match. Only the search words are sent to the job sites."
            ></hud-info-tip>
          </p>
          <div class="field">
            <sl-select id="ss-interval" data-testid="ss-interval" label="Check every" value="24" hoist>
              <sl-option value="1">1 hour</sl-option>
              <sl-option value="6">6 hours</sl-option>
              <sl-option value="12">12 hours</sl-option>
              <sl-option value="24">24 hours</sl-option>
              <sl-option value="72">3 days</sl-option>
              <sl-option value="168">7 days</sl-option>
            </sl-select>
          </div>
          <div class="field">
            <label class="field-label" for="ss-min">Notify me about new listings scoring at least</label>
            <input
              type="number"
              id="ss-min"
              class="field-input"
              data-testid="ss-min"
              min="0"
              max="100"
              step="1"
              value="60"
              inputmode="numeric"
              aria-describedby="ss-min-hint"
              aria-invalid=${this.ssError&&!this.ssError.retry?"true":"false"}
            />
            <p class="field-help" id="ss-min-hint">0–100 match score (60 is a good start; 0 tells you about every new listing).</p>
          </div>
          ${this.ssError?a`<div class="field-error" data-testid="ss-error" role="alert">
                <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${this.ssError.message}</span>
                ${this.ssError.retry?a`<button type="button" class="btn sm" data-testid="ss-retry" @click=${()=>{this.saveSearch()}}>Retry</button>`:d}
              </div>`:d}
        </div>
        <footer class="dlg-foot">
          <button type="button" class="btn ghost" data-testid="ss-cancel" @click=${()=>this.closeSaveSearch()}>Cancel</button>
          <button type="submit" class="btn primary" data-testid="ss-save" ?disabled=${this.ssBusy} aria-busy=${this.ssBusy?"true":"false"}>
            ${this.ssBusy?a`<span class="spin" aria-hidden="true"></span>Saving…`:a`<sl-icon name="bookmark" aria-hidden="true"></sl-icon>Save search`}
          </button>
        </footer>
      </form>
    </dialog>`}render(){const e=this.searching?a`<span class="sr">Searching your job portals and watchlist…</span>`:this.status===ne?a`${qs}<hud-info-tip label="About Jobs search" text=${ne}></hud-info-tip>`:this.status,t=this.ranking==="learned",s=this.rs.results.length;return a`<section aria-labelledby="jobs-h1">
      <div class="stage-head"><h1 id="jobs-h1" tabindex="-1">${lt.label}</h1><hud-learn-this area="jobs"></hud-learn-this></div>
      <hud-tutorial-nudge area="jobs"></hud-tutorial-nudge>
      ${P.active.get()?d:a`<hud-index-status
            data-testid="jobs-index"
            @index-state=${i=>this.indexEmpty=i.detail.empty}
            @index-refreshed=${()=>this.onIndexRefreshed()}
          ></hud-index-status>`}
      <form class="bar" autocomplete="off" @submit=${i=>{this.search(i)}}>
        <label class="sr" for="jobs-query">Search jobs</label>
        <input
          id="jobs-query"
          class="q"
          data-testid="jobs-query"
          data-tutorial="jobs-query"
          aria-describedby=${this.hintsId()??d}
          maxlength="200"
          placeholder="What are you looking for? e.g. senior frontend react typescript"
          .value=${this.q}
          @input=${i=>this.q=i.target.value}
        />
        <label class="sr" for="jobs-location">Location (optional)</label>
        <input id="jobs-location" class="loc" data-testid="jobs-location" data-tutorial="jobs-location" maxlength="100" placeholder="Location (optional)" .value=${this.location} @input=${i=>this.location=i.target.value} />
        <div class="bar-actions">
        <sl-switch data-testid="jobs-remote" data-tutorial="jobs-remote" ?checked=${this.remoteOnly} @sl-change=${i=>this.remoteOnly=i.target.checked}>Remote only</sl-switch>
        <button type="submit" class="btn primary" data-testid="jobs-search" data-tutorial="jobs-search" aria-busy=${this.searching?"true":"false"} aria-disabled=${this.searching?"true":"false"}>
          ${this.searching?a`<span class="spin" aria-hidden="true"></span>Searching…`:a`<sl-icon name="search" aria-hidden="true"></sl-icon>Search`}
        </button>
        ${this.searching?a`<button type="button" class="btn ghost" data-testid="jobs-cancel" @click=${()=>this.cancelSearch()}>Cancel</button>`:d}
        <button type="button" class="btn" data-testid="jobs-save-search" data-tutorial="jobs-save-search" title="Run this search on its own and get a notification when new matches appear" @click=${()=>this.openSaveSearch()}>
          <sl-icon name="bookmark" aria-hidden="true"></sl-icon>Save this search
        </button>
        </div>
      </form>
      ${this.renderHints()}
      <hud-jobs-filters
        .filters=${this.quick}
        .active=${this.active}
        .prefs=${this.savedPrefs}
        .options=${this.filterOptions}
        .busy=${this.refiltering}
        .error=${this.filterError}
        .regionLabel=${this.regionLabel}
        @filters-change=${i=>this.onFilters(i.detail)}
        @prefs-saved=${i=>this.onFiltersSaved(i.detail.preferences)}
        @edit-prefs=${i=>{this.openPrefs(i)}}
      ></hud-jobs-filters>
      <p class="status hint" data-testid="jobs-status" role="status" aria-live="polite">${e}</p>
      ${this.renderIndexFresh()}
      ${this.renderSearchError()} ${this.renderAlso()}
      <div class="grid">
        <section class="panel" aria-labelledby="h-results">
          <header class="panel-head"><h2 class="panel-title" id="h-results" tabindex="-1">
            Results${s?a` <sl-badge variant="neutral" pill>${s}</sl-badge>`:d}
            <span
              class="ranking ${t?"learned":""}"
              data-testid="jobs-ranking"
              data-tutorial="jobs-ranking"
              ?hidden=${this.ranking===null}
              title=${t?"Ranked by a model learned from your feedback (it beat your weights on your newest feedback). Turn it off in Settings → Preferences.":"Ranked by your weights from Settings → Preferences."}
            >${t?"Learned ranking":"Your weights"}</span>
          </h2></header>
          <div class="tools">
            <sl-tooltip trigger="hover" content="Change hard filters and weights here; the results update when you save"
              ><button type="button" class="btn sm" data-testid="jobs-prefs-open" data-tutorial="jobs-prefs-open" aria-haspopup="dialog" @click=${i=>{this.openPrefs(i)}}>
                <sl-icon name="sliders" aria-hidden="true"></sl-icon>Preferences${this.prefsDraft&&!this.prefsOpen?a`<span class="prefs-unsaved" data-testid="jobs-prefs-unsaved"> · unsaved changes</span>`:d}
              </button></sl-tooltip
            >
            <sl-radio-group
                class="sort"
                size="small"
                name="jobs-sort"
                label="Sort"
                data-testid="jobs-sort"
                data-tutorial="jobs-sort"
                .value=${this.sort}
                @sl-change=${i=>{this.sort=i.target.value,this.updateComplete.then(()=>b("jobs:sorted"))}}
              >
                <sl-radio-button value="fit">Best match</sl-radio-button>
                <sl-radio-button value="date">Newest</sl-radio-button>
              </sl-radio-group>
            ${this.renderNewChip()}
            <button type="button" class="btn sm" data-testid="jobs-build-selected" data-tutorial="jobs-build-selected" ?disabled=${!this.selected.size} @click=${()=>{this.buildSelected()}}>
              <sl-icon name="hammer" aria-hidden="true"></sl-icon>${this.selected.size?`Build selected (${this.selected.size})`:"Build selected"}
            </button>
          </div>
          <p class="hint weights" id="prefs-weights-hint">
            Score uses your weights:
            <button type="button" class="link-btn" data-testid="jobs-weights-edit" aria-haspopup="dialog" @click=${i=>{this.openPrefs(i)}}>change them in Preferences</button> ·
            <a href="#settings-learning" data-testid="jobs-learning-link" data-tutorial="jobs-learning-link">see what it learned</a><hud-info-tip
              label="About the match score"
              text="The match score weighs each signal by your ranking weights (0 = ignore, 1 = most): change them in Preferences. Save, Dismiss and Pipeline moves teach it your taste: see what it learned."
            ></hud-info-tip>
          </p>
          ${this.offerShow?a`<hud-rerank-offer @offer-answered=${i=>{this.offerAnsweredBy(i.detail.answer)}}></hud-rerank-offer>`:d}
          ${this.renderRegionsHint()} ${this.renderRefilterError()} ${this.renderRerank()} ${this.renderFilteredBar()}
          <div class="hidden-box" id="jobs-hidden" data-testid="jobs-hidden" role="region" aria-label="Listings hidden by your preferences" ?hidden=${!this.filtered.length||!this.showHidden}>
            ${this.filtered.length&&this.showHidden?a`<div class="sub" tabindex="-1">Hidden by your preferences</div>${this.filtered.map(i=>this.renderHiddenRow(i))}`:d}
          </div>
          <div class="hidden-box" id="jobs-dismissed" data-testid="jobs-dismissed" role="region" aria-label="Dismissed listings" ?hidden=${!this.rs.dismissed.length||!this.showDismissed}>
            ${this.rs.dismissed.length&&this.showDismissed?a`<div class="sub">Dismissed (press Restore to bring one back)</div>${this.rs.dismissed.map(i=>this.renderRow(i))}`:d}
          </div>
          ${this.renderGotoListing()}
          <div
            id="jobs-results"
            data-testid="jobs-results"
            data-tutorial="jobs-results"
            tabindex="-1"
            aria-busy=${this.searching||this.refiltering?"true":"false"}
            data-stale=${this.isStale()?"true":d}
            aria-keyshortcuts="j k"
            aria-describedby="jobs-feed-keys"
            @keydown=${i=>{this.onFeedKey(i)}}
          >${this.renderResults()}</div>
          <p class="sr" id="jobs-feed-keys">In the results, j and k move to the next and previous listing; Enter on a listing opens Why this ranks.</p>
          ${this.rerank.kind==="step"?d:this.renderFeedMore()} ${this.renderLoadMore()}
        </section>
        <div>${this.renderShortlist()}</div>
      </div>
      ${this.undo?a`<div
            class="undo-toast"
            data-testid="feedback-toast"
            role="status"
            @mouseenter=${()=>this.undoHover=!0}
            @mouseleave=${()=>this.undoHover=!1}
            @keydown=${i=>{i.key==="Escape"&&(i.preventDefault(),i.stopPropagation(),this.closeUndo(!0))}}
          >
            <span class="msg">${this.undo.message}</span>
            <button
              type="button"
              class="btn sm primary"
              data-testid="feedback-undo"
              data-tutorial="feedback-undo"
              @click=${()=>{const i=this.undo;this.closeUndo(!1),i?.undo()}}
            ><sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Undo</button>
            <sl-tooltip trigger="hover" content="Close"><button type="button" class="btn ghost sm icon-only" aria-label="Close" @click=${()=>this.closeUndo(!0)}><sl-icon name="x-lg" aria-hidden="true"></sl-icon></button></sl-tooltip>
          </div>`:d}
      ${this.renderDialog()} ${this.renderPrefsDrawer()}
    </section>`}};c.styles=[Qe.styles,ht,L,dt,Ue,A`
      /* One focus treatment (polish D5): the token outline, not the legacy box-shadow ring. */
      a:focus-visible,
      summary:focus-visible,
      .job-row:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
        box-shadow: none;
      }
      .job-row:focus:not(:focus-visible),
      #jobs-results:focus {
        outline: none;
      }
      /* A button that reads as an inline link (opens the Preferences drawer in place). */
      .link-btn {
        display: inline;
        padding: 0;
        border: 0;
        background: none;
        color: var(--accent);
        font: inherit;
        text-decoration: underline;
        text-underline-offset: 2px;
        cursor: pointer;
      }
      .link-btn:hover {
        color: var(--text);
      }
      .link-btn:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
        border-radius: var(--radius-sm);
      }
      /* ------------------------------------------------------------ the search bar */
      .bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .bar .q {
        flex: 3 1 280px;
        width: auto;
      }
      .bar .loc {
        flex: 1 1 160px;
        width: auto;
      }
      /* Remote only, Search and Save this search wrap as one group, never Save alone (round 12 a2-6). */
      .bar-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .bar-actions sl-switch {
        margin-inline-end: var(--sp-2);
      }
      /* p1-17: on a phone the switch has its own line, then Search and Save this search share one. */
      @media (max-width: 599px) {
        .bar-actions {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          width: 100%;
        }
        .bar-actions sl-switch {
          grid-column: 1 / -1;
          margin: 0;
        }
        .bar-actions .btn {
          width: 100%;
          min-width: 0;
        }
        .bar-actions [data-testid='jobs-cancel'] {
          grid-column: 1 / -1;
        }
      }
      .status {
        margin: var(--sp-3) 0;
        max-width: 110ch;
      }
      /* ------------------------------------------------------------ Also search on (p1-14) */
      nav.also {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-3);
        margin-bottom: var(--sp-4);
        font-size: var(--fs-sm);
      }
      nav.also .label {
        color: var(--muted);
      }
      nav.also a {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-height: var(--target-min);
      }
      nav.also details {
        width: 100%;
      }
      nav.also details > summary {
        font-weight: var(--fw-regular);
      }
      .also-more {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1) var(--sp-3);
        padding-inline-start: var(--sp-5);
      }
      .grid {
        display: grid;
        grid-template-columns: minmax(0, 2fr) minmax(280px, 1fr);
        gap: var(--sp-4);
        align-items: start;
      }
      @media (max-width: 1279px) {
        .grid {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      /* ------------------------------------------------------------ the results toolbar (p1-6: one height) */
      .tools {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-3);
      }
      /* job-index phase E: Adzuna asks for its attribution at least 116 × 23 px. */
      a.attribution {
        display: inline-block;
        min-width: 116px;
        min-height: 23px;
        line-height: 23px;
        font-weight: 600;
      }
      .index-fresh {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin: 0 0 var(--sp-2);
        font-size: var(--fs-sm);
      }
      /* job-index D13: the New since your last visit chip and Mark all seen. */
      .new-chip {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      /* Layout only: the Sort label sits inline before its segmented buttons, as a toolbar label. */
      sl-radio-group.sort::part(form-control) {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
      }
      sl-radio-group.sort::part(form-control-label) {
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-xs);
        font-weight: var(--fw-regular);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      .ranking {
        padding: 0 var(--sp-2);
        border-radius: var(--radius-sm);
        background: var(--panel-2);
        color: var(--muted);
        font-size: var(--fs-xs);
        font-weight: var(--fw-regular);
        letter-spacing: var(--track-tight);
        text-transform: none;
      }
      .ranking.learned {
        color: var(--accent);
      }
      .weights {
        margin: 0 0 var(--sp-3);
      }
      /* ------------------------------------------------------------ the rerank bar (p1-13): message, then the action on the right */
      .note-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2) var(--sp-3);
        margin-bottom: var(--sp-3);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .note-bar.warn {
        border-color: rgb(var(--warn-rgb) / 0.5);
      }
      .note-bar .msg {
        flex: 1 1 24ch;
        min-width: 0;
      }
      .note-bar .elapsed {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .note-bar .end {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-inline-start: auto;
      }
      .note-bar .hint {
        flex-basis: 100%;
        margin: 0;
      }
      /* ------------------------------------------------------------ rows (p1-4, p1-5, p1-15, p1-16) */
      .goto-listing {
        margin-bottom: var(--sp-3);
        padding: var(--sp-2);
        border: 1px solid rgb(var(--ai-rgb) / 0.5);
        border-radius: var(--radius);
      }
      .goto-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--sp-2);
      }
      .goto-head h3 {
        margin: 0;
        font-size: var(--fs-sm);
      }
      .job-row {
        display: grid;
        grid-template-columns: var(--target-min) minmax(0, 1fr) auto;
        gap: var(--sp-2) var(--sp-3);
        padding: var(--sp-3) var(--sp-2);
        border-top: var(--border);
        border-radius: var(--radius);
        transition: background var(--dur-fast) var(--ease);
      }
      .job-row:hover {
        background: rgb(var(--text-rgb) / 0.03);
      }
      .job-row:first-child {
        border-top-color: transparent;
      }
      /* Actions, why, notes, description and skills line up with the title (grid column 2). */
      .job-row > .full {
        grid-column: 2 / -1;
      }
      /* Rows with nothing to select (hidden, Saved) have no checkbox gutter. */
      .job-row.no-select {
        grid-template-columns: minmax(0, 1fr) auto;
      }
      .job-row.no-select > .full {
        grid-column: 1 / -1;
      }
      .job-row > label.sel {
        align-self: start;
        justify-content: center;
        margin: 0;
      }
      .job-row.done .jt,
      .job-row.done .jt-link {
        color: var(--muted);
      }
      .jt {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        min-height: var(--target-min);
        min-width: 0;
        font-weight: var(--fw-strong);
        overflow-wrap: anywhere;
      }
      /* The title is the link to the listing (audit round 4, S8/S14): a 24px target. */
      .jt-link {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-height: var(--target-min);
        min-width: 0;
        max-width: 100%;
        color: var(--text);
        text-decoration: none;
      }
      /* no-hidden-text (jobs-4, D3): a word that cannot break (a compound, a pasted URL) breaks
         inside the title column instead of running under the match score. */
      .jt-text {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .jt-link:hover span:first-child {
        text-decoration: underline;
        text-underline-offset: 3px;
      }
      .jt-link sl-icon {
        color: var(--muted);
      }
      /* Saved is a narrow column: a three-line clamp per title (no-hidden-text jobs-3). The full title
         shows in a tooltip on hover, in place while the link has keyboard focus (the tooltip stays
         hover-only, G9), and always on touch screens and phone widths. */
      .no-select .jt-text {
        display: -webkit-box;
        overflow: hidden;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 3;
      }
      .no-select .jt-link:focus .jt-text {
        display: inline;
        overflow: visible;
        -webkit-line-clamp: unset;
      }
      @media (max-width: 599px), (hover: none) {
        .no-select .jt-text {
          display: inline;
          overflow: visible;
          -webkit-line-clamp: unset;
        }
      }
      .no-select .jt sl-tooltip {
        min-width: 0;
        max-width: 100%;
      }
      .jm {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .fit {
        min-width: var(--ctl-lg);
        font-size: var(--fs-xl);
        font-weight: var(--fw-strong);
        line-height: var(--lh-tight);
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      .fit.ok {
        color: var(--ok);
      }
      .fit.bad {
        color: var(--muted);
      }
      .skills {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
        min-width: 0;
      }
      .acts {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      /* Save and Dismiss: one joined pair (a button group), Restore an outline button. */
      .fb-group {
        display: inline-flex;
      }
      /* One shared divider: the second button draws its left edge as an inset line in its own state colour. */
      /* Each button sits in its own sl-tooltip (display: contents), so the pair is matched on those. */
      .fb-group > sl-tooltip + sl-tooltip > .btn {
        border-inline-start-width: 0;
        box-shadow: inset 1px 0 0 var(--line-2);
      }
      .fb-group > sl-tooltip + sl-tooltip > .btn:hover,
      .fb-group > sl-tooltip + sl-tooltip > .btn[aria-pressed='true'] {
        box-shadow: inset 1px 0 0 var(--accent);
      }
      .fb-group > sl-tooltip:first-child > .btn {
        border-start-end-radius: 0;
        border-end-end-radius: 0;
      }
      .fb-group > sl-tooltip + sl-tooltip > .btn {
        border-start-start-radius: 0;
        border-end-start-radius: 0;
      }
      .fb-group .btn:focus-visible {
        position: relative;
      }
      /* p1-16: the Reranked note sits on its own line under the why line. */
      .rr {
        display: flex;
        width: fit-content;
        align-items: center;
        gap: var(--sp-1);
        margin-top: var(--sp-1);
        color: var(--accent);
        font-size: var(--fs-xs);
      }
      /* q1-3: a ghost button alone on its row draws no border at rest, so its icon (not its box) lines
         up with the text column above it. */
      .acts > .btn.ghost.sm:only-child,
      .empty .actions > .btn.ghost.sm:only-child {
        margin-inline-start: calc(var(--sp-2) * -1);
      }
      .acts > .btn.ghost:not(.sm):only-child,
      .empty .actions > .btn.ghost:not(.sm):only-child {
        margin-inline-start: calc(var(--sp-3) * -1);
      }
      /* The empty state's action row: the primary and its secondary wrap together. */
      .start-actions {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .fb-err {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      .reasons {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
        min-width: 0;
      }
      /* no-hidden-text (jobs-1, jobs-2, D3): a long chip (a hidden reason, a skill, a penalty) wraps
         inside its row, its lines centred like a one-line chip, instead of running off the row. */
      .why hud-chip,
      .skills hud-chip,
      .reasons hud-chip {
        min-width: 0;
        max-width: 100%;
      }
      .why hud-chip::part(chip),
      .skills hud-chip::part(chip),
      .reasons hud-chip::part(chip) {
        padding-block: var(--sp-1);
        line-height: var(--lh-tight);
        white-space: normal;
        overflow-wrap: anywhere;
      }
      .jnotes {
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      details.desc > summary {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-weight: var(--fw-regular);
      }
      details.desc > div {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font-size: var(--fs-sm);
        max-height: 240px;
        overflow: auto;
      }
      /* ------------------------------------------------------------ hidden and dismissed (p1-1, p1-7) */
      .filtered {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-3);
        font-size: var(--fs-sm);
      }
      .filtered .filtered-counts {
        color: var(--muted);
      }
      .filtered .btn sl-badge {
        margin-inline-start: calc(var(--sp-1) * -1);
      }
      .hidden-box {
        margin: 0 0 var(--sp-3);
        padding: 0 var(--sp-3) var(--sp-2);
        border: 1px dashed var(--line);
        border-radius: var(--radius);
      }
      /* ------------------------------------------------------------ Why this ranks (p1-2, p1-3) */
      /* One shrinkable track (no-hidden-text jobs-2): a long chip wraps instead of widening the panel. */
      .why {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--sp-2);
        padding: var(--sp-3);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .why > * {
        min-width: 0;
      }
      .why-sum {
        margin: 0;
      }
      .why-features {
        display: grid;
        gap: var(--sp-1);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      /* Fixed tracks, so every bar starts and ends at the same x. */
      .why-features li {
        display: grid;
        grid-template-columns: 22ch minmax(4ch, 1fr) 5ch 10ch;
        align-items: center;
        gap: var(--sp-2);
      }
      .why-label {
        overflow-wrap: anywhere;
      }
      @media (max-width: 599px) {
        .why-features li {
          grid-template-columns: minmax(0, 1fr) 5ch 10ch;
          row-gap: var(--sp-1);
        }
        .why-features .why-bar {
          grid-column: 1 / -1;
          grid-row: 2;
        }
      }
      .why-bar {
        height: var(--sp-1);
        border-radius: var(--radius-pill);
        background: var(--line);
        overflow: hidden;
      }
      .why-bar span {
        display: block;
        height: 100%;
        background: var(--accent);
      }
      .why-val,
      .why-pts {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
        text-align: right;
        white-space: nowrap;
      }
      .why-group {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
      }
      .why-h {
        color: var(--muted);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      .why-none {
        color: var(--muted);
      }
      .why-also {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        flex-basis: 100%;
        min-width: 0;
        gap: var(--sp-1) var(--sp-2);
      }
      .why-also-h {
        flex-basis: 100%;
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .why-also hud-chip::part(chip) {
        border: 1px solid var(--line-2);
      }
      /* ------------------------------------------------------------ the Undo toast */
      .undo-toast {
        position: fixed;
        right: var(--sp-4);
        bottom: calc(var(--dock-offset, 0px) + var(--sp-4));
        z-index: var(--z-toast);
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        max-width: min(420px, calc(100vw - var(--sp-8)));
        padding: var(--sp-2) var(--sp-2) var(--sp-2) var(--sp-3);
        border: var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel-3);
        box-shadow: var(--elev-3);
        font-size: var(--fs-sm);
      }
      .undo-toast .msg {
        flex: 1;
        overflow-wrap: anywhere;
      }
      /* ------------------------------------------------------------ Save this search (dialog.dlg) */
      .dlg .q {
        margin: 0 0 var(--sp-2);
        font-weight: var(--fw-strong);
      }
      .dlg .hint {
        margin: 0 0 var(--sp-3);
      }
      .dlg .field-error {
        margin-top: var(--sp-3);
      }
      /* ------------------------------------------------------------ the feed (p4 T4a) */
      .why-line {
        margin-top: var(--sp-1);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .learned-tag {
        padding: 0 var(--sp-1);
        border: 1px solid rgb(var(--accent-rgb) / 0.5);
        border-radius: var(--radius-sm);
        color: var(--accent);
        font-size: var(--fs-xs);
        font-weight: var(--fw-regular);
      }
      /* Build is each item's main action; the one .primary in the panel stays Search (D15). */
      .btn.cta {
        border-color: var(--accent);
        color: var(--accent);
      }
      .btn.cta:hover {
        background: rgb(var(--accent-rgb) / 0.12);
      }
      /* Results from before a failed search are dimmed and say so (audit round 4, S4). */
      #jobs-results[data-stale='true'] .job-row,
      #jobs-results[aria-busy='true'] .job-row {
        opacity: 0.6;
      }
      .stale-note {
        margin: 0 0 var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .searching {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3) 0;
      }
      .searching-head {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .searching .slow {
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .searching-head .elapsed {
        font-variant-numeric: tabular-nums;
      }
      .skel {
        display: grid;
        gap: var(--sp-1);
        padding: var(--sp-2) 0;
        border-top: var(--border);
      }
      .skel span {
        height: var(--sp-3);
        border-radius: var(--radius-sm);
        background: var(--panel-3);
      }
      .skel span:first-child {
        width: 60%;
      }
      .skel span:last-child {
        width: 40%;
      }
      .feed-more {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        padding: var(--sp-3) 0;
        border-top: var(--border);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* The opener's marker when the drawer was closed with unsaved edits (same accent as Settings' "Unsaved changes"). */
      .prefs-unsaved {
        color: var(--accent);
        font-weight: var(--fw-strong);
      }
      .prefs-change {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-3);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .prefs-change.err {
        border-left-color: var(--bad);
      }
      .prefs-change .elapsed {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      /* The Preferences drawer footer (hud-drawer slot="footer"): the state, then Discard, Save last. */
      /* q1-2: one row, clean or dirty. The state truncates (its full text is its title: the drawer is
         modal, so no sl-tooltip); the buttons never wrap or shrink. */
      .prefs-foot {
        display: flex;
        flex: 1 1 100%;
        flex-wrap: nowrap;
        align-items: center;
        justify-content: flex-end;
        gap: var(--sp-2);
        min-width: 0;
      }
      .prefs-foot .prefs-state {
        flex: 1 1 auto;
        min-width: 0;
        margin-inline-end: auto;
        overflow-wrap: anywhere;
        line-height: var(--lh-tight);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .prefs-foot .btn {
        flex: none;
      }
      .prefs-foot .prefs-state.dirty {
        color: var(--accent);
        font-weight: var(--fw-strong);
      }
      @media (max-width: 599px) {
        .prefs-foot .bar-long {
          display: none;
        }
      }
      @media (min-width: 600px) {
        .prefs-foot .bar-short {
          display: none;
        }
      }
      /* ------------------------------------------------------------ improve-job-search (Track C) */
      /* The query tip and "This search reads as" (jobs-tip): in flow under the whole search bar, at
         the search field's left edge, small muted text after an info icon; sp-2 below the bar. */
      .qhints {
        display: flex;
        align-items: flex-start;
        gap: var(--sp-1);
        max-width: 110ch;
        margin: var(--sp-2) 0 0;
        color: var(--muted);
        font-size: var(--fs-xs);
        line-height: var(--lh);
      }
      .qhints sl-icon {
        flex: none;
        /* One text line tall, so the icon sits on the first line when the tip wraps. */
        height: calc(var(--fs-xs) * var(--lh));
      }
      /* The filter bar follows the search bar (or the tip) one sp-3 step down. */
      hud-jobs-filters {
        margin-top: var(--sp-3);
      }
      .also-on {
        margin-top: var(--sp-1);
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .also-on a {
        color: var(--accent);
      }
      .also-on a:focus-visible,
      .elig-chip:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .elig-chip {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-height: var(--target-min);
        padding: 0 var(--sp-2);
        border: 1px solid rgb(var(--warn-rgb) / 0.5);
        border-radius: var(--radius-sm);
        background: rgb(var(--warn-rgb) / 0.1);
        color: var(--text);
        font: inherit;
        font-size: var(--fs-xs);
        cursor: pointer;
      }
      .elig-chip[aria-expanded='true'] .chev {
        transform: rotate(180deg);
      }
      .elig-details {
        margin-top: var(--sp-1);
        padding: var(--sp-2) var(--sp-3);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .elig-details p {
        margin: 0;
      }
      .dym {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-top: var(--sp-2);
      }
      .all-hidden .ah-h {
        margin: 0;
        color: var(--text);
      }
      .ah-list {
        display: grid;
        gap: var(--sp-2);
        margin: var(--sp-2) 0 0;
        padding: 0;
        list-style: none;
      }
      .ah-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-3);
      }
      .ah-name {
        color: var(--text);
      }
      .ah-alone {
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .ah-row .btn {
        margin-inline-start: auto;
      }
      #jobs-hidden .sub:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }
      .dym-h {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .regions-hint {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
        margin: 0 0 var(--sp-3);
      }
      .refilter-err {
        margin-bottom: var(--sp-3);
      }
      .load-more {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2) var(--sp-3);
        padding: var(--sp-3) 0 0;
        border-top: var(--border);
      }
      .load-more .counts {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-variant-numeric: tabular-nums;
      }
      .load-more .busy {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .load-more .error {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      .load-more .elapsed {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-variant-numeric: tabular-nums;
      }
      #h-results:focus {
        outline: none;
      }
      #h-results:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      @media (prefers-reduced-motion: reduce) {
        .job-row {
          transition: none;
        }
      }
    `];c.FEED_KEYS=["q","location","remoteOnly","status","searched","searchError","sourceErrors","also","ranking","rs","filtered","filteredCounts","showHidden","fb","showDismissed","fbErr","selected","newIds","newKind","newOnly","whyOpen","sort","rerank","feedRequested","searchId","rerankInfo","lastQuery","shownRun","quick","active","refilterError","filterError","didYouMean","parsed","hasMore","offerShow","eligOpen","scoreOrder","sentFilters","appliedQuick"];u([h()],c.prototype,"q",2);u([h()],c.prototype,"location",2);u([h()],c.prototype,"remoteOnly",2);u([h()],c.prototype,"searching",2);u([h()],c.prototype,"searchStarted",2);u([h()],c.prototype,"status",2);u([h()],c.prototype,"searched",2);u([h()],c.prototype,"searchError",2);u([h()],c.prototype,"sourceErrors",2);u([h()],c.prototype,"also",2);u([h()],c.prototype,"ranking",2);u([h()],c.prototype,"rs",2);u([h()],c.prototype,"indexEmpty",2);u([h()],c.prototype,"filtered",2);u([h()],c.prototype,"filteredCounts",2);u([h()],c.prototype,"showHidden",2);u([h()],c.prototype,"fb",2);u([h()],c.prototype,"showDismissed",2);u([h()],c.prototype,"fbErr",2);u([h()],c.prototype,"fbBusy",2);u([h()],c.prototype,"selected",2);u([h()],c.prototype,"built",2);u([h()],c.prototype,"queued",2);u([h()],c.prototype,"newIds",2);u([h()],c.prototype,"newKind",2);u([h()],c.prototype,"newOnly",2);u([h()],c.prototype,"indexFresh",2);u([h()],c.prototype,"seenBusy",2);u([h()],c.prototype,"whyOpen",2);u([h()],c.prototype,"sort",2);u([h()],c.prototype,"rerank",2);u([h()],c.prototype,"shortlist",2);u([h()],c.prototype,"shortlistError",2);u([h()],c.prototype,"undo",2);u([h()],c.prototype,"now",2);u([h()],c.prototype,"ssQuery",2);u([h()],c.prototype,"ssBusy",2);u([h()],c.prototype,"ssError",2);u([h()],c.prototype,"feedRequested",2);u([h()],c.prototype,"prefsOpen",2);u([h()],c.prototype,"prefsDraft",2);u([h()],c.prototype,"prefsChange",2);u([h()],c.prototype,"prefsBar",2);u([h()],c.prototype,"prefsSavedHere",2);u([h()],c.prototype,"quick",2);u([h()],c.prototype,"active",2);u([h()],c.prototype,"refiltering",2);u([h()],c.prototype,"refilterError",2);u([h()],c.prototype,"filterError",2);u([h()],c.prototype,"didYouMean",2);u([h()],c.prototype,"turningOff",2);u([h()],c.prototype,"parsed",2);u([h()],c.prototype,"hasMore",2);u([h()],c.prototype,"offerShow",2);u([h()],c.prototype,"eligOpen",2);u([h()],c.prototype,"savedPrefs",2);u([h()],c.prototype,"inferred",2);u([h()],c.prototype,"regionsInUse",2);u([h()],c.prototype,"filterOptions",2);u([h()],c.prototype,"moreLead",2);u([h()],c.prototype,"dymPressed",2);u([be("#jobs-query")],c.prototype,"queryInput",2);u([be("dialog")],c.prototype,"dialog",2);u([h()],c.prototype,"moreStale",2);u([h()],c.prototype,"gotoListing",2);c=u([F("hud-stage-jobs")],c);export{c as HudStageJobs};
