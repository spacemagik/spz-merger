import puppeteer from "puppeteer-core";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const URL = "http://localhost:5179";

const ONLY = process.env.ONLY || ""; // substring: add only matching file(s)
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: "new",
  protocolTimeout: 180000,
  args: [
    "--no-sandbox",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--window-size=1280,800",
  ],
});

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });

const logs = [];
const errors = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => errors.push(`PAGEERROR: ${e.message}`));
page.on("requestfailed", (r) =>
  errors.push(`REQFAIL: ${r.url()} ${r.failure()?.errorText}`),
);

await page.goto(URL, { waitUntil: "networkidle2", timeout: 30000 });
await page.evaluate(() => {
  window.__ctxLost = false;
  const c = document.querySelector("#viewport canvas");
  if (c) c.addEventListener("webglcontextlost", () => { window.__ctxLost = true; });
});
await page.waitForSelector("#fileList .add", { timeout: 10000 });

// Add the two test worlds.
const rows = await page.$$eval("#fileList li", (lis) =>
  lis.map((li) => li.querySelector(".name")?.textContent || ""),
);
console.log("Files:", rows.join(", "));
const handles = await page.$$("#fileList li");
let added = 0;
for (let i = 0; i < handles.length; i++) {
  if (ONLY && !rows[i].includes(ONLY)) continue;
  const btn = await handles[i].$(".add");
  if (!btn) continue;
  console.log(`Adding ${rows[i]} …`);
  await btn.click();
  added++;
  await new Promise((r) => setTimeout(r, 12000));
}
console.log(`Added ${added} file(s)`);

await new Promise((r) => setTimeout(r, 1500));

const state = await page.evaluate(() => ({
  objects: document.querySelectorAll("#objectList li").length,
  overlayHidden: getComputedStyle(document.getElementById("overlay")).display === "none",
  exportDisabled: document.getElementById("exportBtn").disabled,
  transformPanelShown: !document.getElementById("transformPanel").hidden,
  hud: document.getElementById("hud").textContent,
  ctxLost: window.__ctxLost,
}));

await page.screenshot({ path: "/tmp/spz-smoke.png" });

console.log("STATE:", JSON.stringify(state, null, 2));
console.log("\n--- console (last 25) ---");
console.log(logs.slice(-25).join("\n"));
console.log("\n--- errors ---");
console.log(errors.length ? errors.join("\n") : "(none)");

await browser.close();
process.exit(errors.length ? 1 : 0);
