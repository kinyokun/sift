// End-to-end keyboard, recent projects, local status and app hand-off in the dev bridge.
import { chromium } from "playwright-core";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const browser = await chromium.launch({channel:process.env.CHANNEL ?? "chrome"});
const root = mkdtempSync(join(tmpdir(),"sift-localized-"));
const errors = [];
try {
  for (const letter of "abcdefgh") copyFileSync(process.argv[2], join(root, letter + ".jpg"));
  const p = await browser.newPage({locale:"en-US", viewport:{width:1320,height:800}});
  p.setDefaultTimeout(7500);
  p.on("pageerror", e=>errors.push(e.message));
  await p.route("**/invoke/last_session", r=>r.fulfill({body:"null",contentType:"application/json",headers:{"Access-Control-Allow-Origin":"*"}}));
  const launched=[];
  p.on("request", r=>{ if(r.url().endsWith("/open_with")) launched.push(r.postDataJSON()); });
  await p.addInitScript(()=>localStorage.setItem("sift.settings", JSON.stringify({
    lang:"zh", onboarded:true, editor:"/Applications/First.app", xmpSync:false, folderResults:false, stacks:false, autoAdvance:true,
  })));
  await p.goto(dev+"/?bridge="+bridge+"&platform=macos&editor=/Applications/Second.app&pick="+encodeURIComponent(root));
  await p.locator(".welcome button.primary").click();
  await p.locator(".cell img").first().waitFor();
  await p.waitForLoadState("networkidle");
  await p.evaluate(async()=>{ window.s=(await import("/src/lib/store.ts")).useStore.getState; });
  assert.equal(await p.locator("html").getAttribute("lang"),"zh-CN");
  await p.evaluate(()=>s().openSettings("editors"));
  await p.getByText("添加编辑软件…",{exact:true}).first().click();
  await p.getByRole("button",{name:"设为默认",exact:true}).click();
  assert.deepEqual(await p.evaluate(()=>[s().settings.editor,s().settings.editors.length]),["/Applications/Second.app",2]);
  await p.getByRole("tab",{name:"通用",exact:true}).click();
  await p.getByRole("tab",{name:"English",exact:true}).click();
  await p.waitForFunction(()=>document.documentElement.lang==="en");
  await p.getByRole("tab",{name:"Shortcuts",exact:true}).click();
  const preset=p.getByLabel("Shortcut preset");
  await preset.selectOption("lightroom");
  const key=k=>p.keyboard.press(k);
  await key("Escape");
  await p.locator(".cell").first().click();
  await key("p");
  assert.equal(await p.evaluate(()=>s().flags["a.jpg"]),1);
  await key("ControlOrMeta+e");
  await p.waitForTimeout(280);
  assert.equal(launched[0]?.program,"/Applications/Second.app");
  await p.locator(".cell").first().click({button:"right"});
  await p.getByRole("menuitem",{name:"Open in editor",exact:true}).click();
  await p.locator(".context-menu").getByText("First",{exact:true}).click();
  await p.waitForTimeout(240);
  assert.equal(launched[1]?.program,"/Applications/First.app");
  assert.equal(await p.evaluate(()=>s().settings.editor),"/Applications/Second.app");
  await p.evaluate(()=>s().openSettings("keys"));
  await preset.selectOption("mechanic");
  await key("Escape");
  await key("t");
  assert.equal(await p.evaluate(()=>s().flags["a.jpg"]),undefined);
  // The ordinary viewer intentionally still responds to repeated X events.
  await p.locator(".cell").first().dblclick();
  await p.locator(".tier.full.ready").first().waitFor();
  for(let i=0;i<4;i++){ await p.keyboard.down("x");await p.waitForTimeout(90); }
  await p.keyboard.up("x");
  assert.equal(await p.evaluate(()=>Object.values(s().flags).filter(v=>v===-1).length),4);
  await key("Escape");
  await p.evaluate(()=>s().flushEdits());
  assert.equal(await p.locator(".pass-status").textContent(),"Progress on this device");
  let offline=true;
  await p.route("**/invoke/save_session",r=>offline ? r.fulfill({body:'{"resultsPending":true}',contentType:"application/json",headers:{"Access-Control-Allow-Origin":"*"}}):r.continue());
  await p.evaluate(()=>{s().setSettings({folderResults:true});s().retrySession();});
  await p.locator(".pass-status.has-error").waitFor();
  offline=false;
  await p.locator(".pass-status").click();
  await p.waitForFunction(()=>s().syncState==="saved");
  assert.equal(await p.locator(".pass-status").textContent(),"Synced");
  await p.evaluate(()=>s().closeFolder());
  await p.locator(".recent-item").waitFor();
  await p.locator(".recents-head .link").click();
  assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem("sift.recentSummaries"))),{});
  assert.deepEqual(errors,[]);
  console.log("Live language switch, two editor routes, shortcut presets, key repeat, sync failure/retry, recent privacy passed.");
}finally{
  await browser.close();
  rmSync(root,{recursive:true,force:true});
}
