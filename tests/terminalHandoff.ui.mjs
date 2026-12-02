import assert from "node:assert/strict";
import {chromium} from "playwright";
const browser=await chromium.launch({channel:"chrome",headless:true});
try{
const page=await browser.newPage({viewport:{width:1200,height:800}});
await page.goto(new URL("/tests/fixtures/terminal-handoff.html",process.env.CREWVELA_UI_URL||"http://localhost:1420").href);
const button=name=>page.getByRole("button",{name,exact:true});
await button("工作交接").click();
await page.getByLabel("交代给接手者（可选）").fill("审查最近修改");
await button("预览交接内容").click();
await page.getByText("工作目录：G:\\tmp", {exact:false}).waitFor();
await button("确认交接").click();
await page.getByRole("alert").waitFor();
await button("撤销并恢复来源").click();
await page.getByText("已撤销",{exact:true}).waitFor();
await button("预览交接内容").click(); await button("确认交接").click();
await page.getByText("已提交到接手终端",{exact:true}).waitFor();
await button("关闭").click();await button("工作交接").click();
await button("预览新增进展并接回原会话").click();
assert.match(await page.locator(".terminal-handoff pre").first().innerText(),/新增进展/);
await button("确认交接").click(); await button("关闭").click();
await page.getByText("CLI fixture",{exact:true}).waitFor();
console.log("PASS terminal title bar → preview → failed launch → recovery → handoff → return");
} finally {await browser.close();}
