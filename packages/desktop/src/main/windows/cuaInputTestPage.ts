import { CUA_DIAGNOSTIC_PASTE, CUA_DIAGNOSTIC_TEXT } from "@lcode/shared";

// 测试页没有 preload 或远程资源，只有沙箱内的真实输入事件能推进断言。
export function inputTestPage(title: string, zh: boolean) {
  const instructions = zh
    ? "正在验证键鼠输入。按 Esc、切换窗口或关闭此窗口可立即停止。"
    : "Testing keyboard and pointer input. Press Esc, switch windows or close this window to stop.";
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
  <title>${title}</title><style>
  :root{color-scheme:light dark}body{font:menu;margin:20px}textarea{width:100%;box-sizing:border-box;resize:none;padding:8px}
  </style><p role="status">${instructions}</p><textarea aria-label="${title}" rows="5" spellcheck="false"></textarea>`;
}

export const observeInputTest = `(() => {
  const field=document.querySelector("textarea");
  let clicked=false, typed=false, pasted=false, down=0, up=0;
  const text=${JSON.stringify(CUA_DIAGNOSTIC_TEXT)}, rich=${JSON.stringify(CUA_DIAGNOSTIC_PASTE)};
  field.addEventListener("click",e=>{if(e.isTrusted&&e.button===0)clicked=true;});
  field.addEventListener("input",e=>{if(e.isTrusted&&field.value===text)typed=true;});
  field.addEventListener("paste",e=>{
    if(!e.isTrusted||!typed)return;
    const html=e.clipboardData?.getData("text/html");
    pasted=!!html&&/<b[^>]*>LCode<\\/b>/i.test(html);
  });
  field.addEventListener("keydown",e=>{if(e.isTrusted&&e.key==="ArrowLeft"&&!e.repeat)down++;});
  field.addEventListener("keyup",e=>{if(e.isTrusted&&e.key==="ArrowLeft")up++;});
  window.verify=step=>new Promise(resolve=>{
    const until=performance.now()+1800;
    function verify(){
      if(!document.hasFocus())return resolve(false);
      const focused=field===document.activeElement;
      if(step==="ready")return resolve(!clicked||focused);
      if(focused && (
        (step==="pointer" && clicked)||
        (step==="text" && typed && field.value===text)||
        (step==="paste" && pasted && field.value===text+rich)||
        (step==="down" && down===1 && up===0)||
        (step==="up" && down===1 && up===1)
      ))return resolve(true);
      if(performance.now()>=until)return resolve(false);
      requestAnimationFrame(verify);
    }
    verify();
  });
})();`;
