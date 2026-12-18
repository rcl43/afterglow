import "./dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { build } from "../scripts/build.mjs";
import { crc32 } from "../scripts/zip.mjs";

// Reads a zip's central directory back, to check what build() wrote.
function unzip(buf) {
  const files = new Map();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = buf.readUInt32LE(end + 16);
  const count = buf.readUInt16LE(end + 10);
  for (let i = 0; i < count; i++) {
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = inflateRawSync(buf.subarray(start, start + size));
    assert.equal(crc32(data), buf.readUInt32LE(p + 16), `CRC of ${name}`);
    files.set(name, data);
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
}

test("build writes an importable solution layout", () => {
  const { out } = build();
  const files = unzip(readFileSync(out));
  for (const name of ["[Content_Types].xml", "solution.xml", "customizations.xml"]) assert.ok(files.has(name), name);

  const parse = (name) => {
    const doc = new DOMParser().parseFromString(files.get(name).toString("utf8"), "application/xml");
    assert.equal(doc.getElementsByTagName("parsererror").length, 0, `${name} is well-formed`);
    return doc;
  };
  const solution = parse("solution.xml");
  const customizations = parse("customizations.xml");
  parse("[Content_Types].xml");

  const roots = Array.from(solution.getElementsByTagName("RootComponent")).map((r) => `${r.getAttribute("type")}:${r.getAttribute("schemaName")}`);
  assert.ok(roots.includes("50::RibbonDiffXml"));

  const resources = Array.from(customizations.getElementsByTagName("WebResource"));
  assert.equal(resources.length, roots.length - 1);
  for (const wr of resources) {
    const fileName = wr.getElementsByTagName("FileName")[0].textContent.replace(/^\//, "");
    assert.ok(files.has(fileName), `${fileName} is in the zip`);
    assert.ok(roots.includes(`61:${wr.getElementsByTagName("Name")[0].textContent}`));
  }

  // Every library the ribbon calls is in the solution.
  const libs = Array.from(customizations.querySelectorAll("JavaScriptFunction, CustomRule")).map((el) => el.getAttribute("Library").replace("$webresource:", ""));
  const names = resources.map((wr) => wr.getElementsByTagName("Name")[0].textContent);
  for (const lib of libs) assert.ok(names.includes(lib), lib);
});

test("every module the pane imports is packaged", () => {
  const manifest = JSON.parse(readFileSync(new URL("../solution/solution.json", import.meta.url), "utf8"));
  const shipped = new Set(manifest.webResources.map((wr) => wr.file));
  for (const file of ["src/pane.js", "src/lib/context.js"]) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    for (const [, spec] of src.matchAll(/from\s+"(\.[^"]+)"/g)) {
      const resolved = new URL(spec, new URL(`../${file}`, import.meta.url)).pathname.split("/report-runner/")[1];
      assert.ok(shipped.has(resolved), `${file} imports ${resolved}`);
    }
  }
});
