import{a6 as e,a5 as r}from"./app.js";function f(t,n){const s=()=>{e.get().stage===t&&r(n())},i=e.subscribe(a=>{a.stage===t&&!a.item&&s()});return{sync:s,off:i}}export{f as t};
