"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const { createRequire } = require("node:module");

async function main() {
  const { JSDOM } = require("jsdom");
  const dom = new JSDOM('<main><a href="/x">One &amp; two</a><p>Three</p><script>globalThis.executed = true</script></main>');
  try {
    const doc = dom.window.document;
    assert.equal(doc.querySelector("main > a[href='/x']").textContent, "One & two");
    assert.equal(doc.querySelector("main p").textContent, "Three");
    assert.match(dom.serialize(), /One &amp; two/);
    assert.equal(dom.window.executed, undefined);
  } finally {
    dom.window.close();
  }

  const purifier = require("isomorphic-dompurify");
  assert.equal((purifier.default ?? purifier).sanitize("<p>ok</p><script>bad</script>"), "<p>ok</p>");

  const React = require("react");
  const { render } = require("@react-email/render");
  const { Text } = require("@react-email/components");
  const email = React.createElement(Text, null, "UOC email fixture");
  assert.match(await render(email), /UOC email fixture/);
  assert.match(await render(email, { plainText: true }), /UOC email fixture/);

  const mailer = require("nodemailer");
  const transport = mailer.createTransport({ streamTransport: true, buffer: true });
  const result = await transport.sendMail({
    from: "sender@example.invalid", to: "recipient@example.invalid",
    subject: "UOC synthetic fixture", text: "Offline mail test"
  });
  assert.match(result.message.toString(), /Offline mail test/);
  const credentials = require("next-auth/providers/credentials").default;
  assert.equal(credentials({ credentials: {}, authorize: async () => null }).type, "credentials");

  const ExcelJS = require("exceljs");
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Fixture").addRow(["UOC", 42]);
  const data = await workbook.xlsx.writeBuffer();
  const copy = new ExcelJS.Workbook();
  await copy.xlsx.load(data);
  assert.equal(copy.getWorksheet("Fixture").getCell("B1").value, 42);
  const streamed = [];
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([Buffer.from(data)]), {});
  for await (const worksheet of reader) for await (const row of worksheet) streamed.push(row.values);
  assert.equal(streamed[0][2], 42);

  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "uoc-dep-"));
  try {
    const tar = require("tar");
    await fs.writeFile(path.join(temp, "fixture.txt"), "archive fixture");
    await tar.c({ cwd: temp, file: path.join(temp, "fixture.tar") }, ["fixture.txt"]);
    await fs.mkdir(path.join(temp, "unpacked"));
    await tar.x({ cwd: path.join(temp, "unpacked"), file: path.join(temp, "fixture.tar") });
    assert.equal(await fs.readFile(path.join(temp, "unpacked", "fixture.txt"), "utf8"), "archive fixture");
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }

  const postcss = require("postcss");
  assert.equal(postcss.parse("p { color: red }").first.first.value, "red");
  const child = require("cross-spawn").sync(process.execPath, ["-e", "process.stdout.write('uoc')"]);
  assert.equal(child.status, 0);
  assert.equal(child.stdout.toString(), "uoc");

  // Every external integration is intentionally offline. Test transport code using a mock.
  for (const consumer of ["jsdom", "@ai-sdk/openai"]) {
    const { MockAgent, fetch } = createRequire(require.resolve(consumer))("undici");
    const agent = new MockAgent();
    agent.disableNetConnect();
    try {
      agent.get("http://fixture.invalid").intercept({ path: "/", method: "GET" }).reply(200, "fixture");
      assert.equal(await (await fetch("http://fixture.invalid/", { dispatcher: agent })).text(), "fixture");
    } finally {
      await agent.close();
    }
  }
  console.log("Offline HTML, email, authentication provider, spreadsheet, archive, CSS, spawn and HTTP dependency checks passed.");
}
main().catch(e => { console.error(e); process.exitCode = 1; });
