// 測試頁。含 SECRET 的字串都是使用者看不到的內容，出現在觀察結果就是洩漏。
const html = (body: string, head = "") => `<!doctype html><html lang="zh-TW"><head><meta charset="utf-8"><title>SECRET-title</title><style>body{margin:0;font:16px sans-serif}${head}</style></head><body>${body}</body></html>`;
const at = (x: number, y: number, w = 200, h = 30) => `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;`;

const HIDDEN = [
  `<p style="display:none">SECRET-display</p>`, `<p style="visibility:hidden">SECRET-visibility</p>`, `<div style="opacity:0"><b>SECRET-opacity</b><button>SECRET-opacity-button</button></div>`,
  `<p hidden>SECRET-hidden</p>`, `<p style="position:absolute;left:-9999px">SECRET-offleft</p>`, `<p style="${at(0, 3000)}">SECRET-below</p>`, `<a href="/x" style="${at(0, 2000)}">SECRET-link-below</a>`,
  `<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap">SECRET-sronly</span>`,
  `<p style="color:#fff">SECRET-samecolor</p>`, `<p style="color:transparent">SECRET-transparent</p>`, `<p style="font-size:1px">SECRET-tiny</p>`, `<div style="text-indent:-9999px;overflow:hidden">SECRET-indent</div>`,
  `<div style="height:0;overflow:hidden">SECRET-collapsed</div>`, `<div style="clip-path:inset(100%)">SECRET-clippath</div>`, `<details><summary>常見問題</summary>SECRET-details</details>`,
  `<div style="${at(600, 100)}"><button style="width:200px;height:30px">SECRET-covered</button></div><div style="${at(600, 100)}background:#123"></div>`,
  `<div style="${at(600, 150)}">SECRET-passthru</div><div style="${at(600, 150)}background:#123;pointer-events:none"></div>`,
  `<div style="${at(600, 200, 200, 20)}overflow:hidden;line-height:20px">第一行<br>SECRET-clipped-line</div>`,
  `<div style="${at(600, 240, 48, 20)}overflow:hidden;white-space:nowrap;font:16px monospace">看得到SECRET-clipped-tail</div>`,
  `<button style="${at(600, 280, 40)}" id="SECRET-id" class="SECRET-class" data-x="SECRET-data" aria-label="SECRET-aria" title="SECRET-tooltip"><svg width="16" height="16"><title>SECRET-svgtitle</title><circle cx="8" cy="8" r="6"/></svg></button>`,
  `<a href="/SECRET-href" style="${at(600, 320)}">可見連結</a>`, `<img alt="SECRET-alt" style="${at(600, 360, 20, 20)}" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/%3E">`,
  `<a href="/trap" style="${at(600, 400)}"></a>`, `<input type="hidden" value="SECRET-hiddeninput">`,
  `<select style="${at(600, 440)}"><option>請選擇</option><option>SECRET-option</option></select>`,
  `<input type="password" value="SECRET-password" style="${at(600, 480)}">`, `<input placeholder="SECRET-placeholder" value="已填內容" style="${at(600, 520)}">`,
  `<i style="${at(600, 560, 24, 24)}font-family:'Material Icons'">SECRET-ligature</i>`,
  `<!-- SECRET-comment --><noscript>SECRET-noscript</noscript><template>SECRET-template</template><script>/* SECRET-script */</script>`,
  `<div id="closed"></div><script>document.getElementById("closed").attachShadow({mode:"closed"}).innerHTML="<p>SECRET-closed</p>"</script>`,
  `<p aria-hidden="true">畫面上有的字</p>`, `<div style="${at(600, 600)}"><span>透明層下的字</span></div><div style="${at(600, 600)}"></div>`,
];

export const PAGES: Record<string, string> = {
  "/hidden": html(HIDDEN.join("\n")),
  "/form": html(`
    <label for="n">姓名</label><input id="n" value="王小明"><input placeholder="搜尋書名">
    <label><input type="checkbox" checked>同意條款</label>
    <input type="checkbox" id="c" style="opacity:0;position:absolute" checked><label for="c">自訂勾選</label>
    <button disabled>送出</button><button aria-pressed="true" style="text-transform:uppercase">bold</button>
    <div style="cursor:pointer;width:200px"><b>卡片</b><span>說明</span></div>
    <select size="3"><option>甲</option><option selected>乙</option></select>
    <p>這是<a href="/x">一段</a>文字。</p><input autofocus value="焦點">`),
  "/frame": html(`<h1>外層</h1><iframe src="/inner" style="${at(100, 200, 300, 200)}border:5px solid #000;padding:10px"></iframe>
    <div style="${at(100, 330, 400, 100)}background:#eee">蓋住下半部</div><iframe src="/secretframe" style="display:none"></iframe><iframe src="/secretframe" style="${at(0, 2000)}"></iframe>`),
  "/inner": html(`<button style="${at(20, 30, 80, 30)}background:#f00;border:0;padding:0"></button><p style="margin:70px 0 0">內層文字</p><p style="${at(0, 130)}margin:0">SECRET-frame-covered</p><p style="${at(0, 400)}">SECRET-frame-below</p>`),
  "/secretframe": html("SECRET-frame"),
  "/shadow": html(`<x-card><span>插槽文字</span><em slot="none">SECRET-unslotted</em></x-card><script>
    customElements.define("x-card",class extends HTMLElement{constructor(){super();this.attachShadow({mode:"open"}).innerHTML='<style>p{color:#111}</style><p>影子文字</p><button>影子按鈕</button><p style="display:none">SECRET-shadow</p><slot></slot><x-deep></x-deep>'}});
    customElements.define("x-deep",class extends HTMLElement{constructor(){super();this.attachShadow({mode:"open"}).innerHTML='<a href="/y">第二層連結</a>'}})</script>`),
  "/scroll": html(`<div style="height:3000px;width:2000px"></div><p style="${at(0, 100)}">SECRET-scrolled-away</p><button style="${at(340, 1200, 120, 40)}background:#f00;border:0"></button><script>scrollTo(40,900)</script>`),
  "/locked": html(`<div style="height:3000px">內容</div>`, "body{overflow:hidden}"),
  "/overlay": html(`<p>背景文字</p><button style="${at(500, 380)}">SECRET-behind</button><div style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div><div role="dialog" style="${at(400, 300, 480, 200)}background:#fff">確定取消預約嗎？<button>確定</button></div>`),
  "/modal": html(`<button>後方按鈕</button><dialog>請先閱讀<button>知道了</button></dialog><script>document.querySelector("dialog").showModal()</script>`),
  "/alert": html(`<h1>歡迎</h1><script>alert("本站公告")</script><p>公告後的內容</p>`),
  "/confirm": html(`<h1>歡迎</h1><script>onload=()=>setTimeout(()=>confirm("要繼續嗎"),30)</script>`),
  "/late": html(`<p id="p">載入中</p><script>setTimeout(async()=>{p.textContent=await(await fetch("/slow?ms=700")).text()},100)</script>`),
  "/spinner": html(`<p>轉圈圈</p><div style="${at(100, 100, 50, 50)}background:red;animation:s 1s linear infinite"></div>`, "@keyframes s{to{transform:rotate(360deg)}}"),
  "/frame-hang": html(`<p>主頁</p><iframe src="/hang"></iframe>`),
  "/clock": html(`<p id="p">0</p><script>let n=0;setInterval(()=>p.textContent=++n,40)</script>`),
  "/login": html(`<h1>會員登入</h1><input name="u"><input type="password"><button>登入</button>`),
  "/robot": html(`<h1>請確認您是真人</h1><iframe src="/recaptcha/anchor"></iframe>`),
  "/recaptcha/anchor": html("驗證"),
  "/popup": html(`<p>主頁</p><script>open("/form")</script>`),
  "/local": html(`<p>主頁</p><iframe src="file:///C:/Windows/win.ini"></iframe><script>setTimeout(()=>location.href="file:///C:/Windows/win.ini",50)</script>`),
  "/permissions": html(`<p id="p">等待</p><script>(async()=>{const geo=await new Promise(r=>navigator.geolocation.getCurrentPosition(()=>r("ok"),()=>r("denied")));p.textContent="定位 "+geo+"；通知 "+await Notification.requestPermission()})()</script>`),
  "/store": html(`<p id="p"></p><script>const had=document.cookie+"|"+(localStorage.k??"");document.cookie="k=1";localStorage.k="1";p.textContent="先前："+had</script>`),
  "/freeze": html(`<p>凍結</p><script>onload=()=>setTimeout(()=>{for(;;);},50)</script>`),
  "/redirect-js": html(`<script>location.replace("/login")</script>`),
  "/huge": html(Array.from({ length: 4000 }, (_, i) => `<div><a href="/${i}">項目 ${i}</a></div>`).join("")),
};
