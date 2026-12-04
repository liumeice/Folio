import assert from "node:assert/strict";
import test from "node:test";
import { leaf, normalizeRoot, normDir, parseFolioUrl, sameDir } from "../../src/lib/paths.ts";

test("leaf：根路径/UNC/尾分隔符", () => {
  assert.equal(leaf("D:\\"), "D:");
  assert.equal(leaf("D:\\docs\\a.md"), "a.md");
  assert.equal(leaf("\\\\server\\share\\"), "share");
  assert.equal(leaf("\\\\server\\share\\dir\\"), "dir");
  assert.equal(leaf(""), "");
});

test("normDir / sameDir：分隔符、大小写、裸盘符、UNC、\\\\?\\", () => {
  assert.equal(normDir("D:\\Docs\\"), "d:/docs");
  assert.equal(normDir("D:/Docs"), "d:/docs");
  assert.equal(normDir("D:"), "d:/");
  assert.equal(normDir("D:\\"), "d:/");
  assert.equal(normDir("\\\\?\\D:\\Docs"), "d:/docs");
  assert.equal(normDir("\\\\server\\share\\"), "//server/share");
  assert.equal(sameDir("D:\\Docs\\", "d:/docs"), true);
  assert.equal(sameDir("D:\\Docs", "D:\\Docs2"), false);
  assert.equal(sameDir("\\\\server\\share\\", "//server/share"), true);
});

test("normalizeRoot：裸盘符与尾分隔符", () => {
  assert.equal(normalizeRoot("D:"), "D:\\");
  assert.equal(normalizeRoot("D:\\"), "D:\\");
  assert.equal(normalizeRoot("D:\\docs\\"), "D:\\docs");
  assert.equal(normalizeRoot("\\\\server\\share"), "\\\\server\\share");
});

test("parseFolioUrl：两种深链形态", () => {
  assert.deepEqual(parseFolioUrl("folio://open?doc=guide&sec=Intro"), {
    slug: "guide",
    path: null,
    sec: "Intro",
  });
  assert.deepEqual(parseFolioUrl("folio://open?doc=C%3A%5Cdocs%5Ca.md&sec=1"), {
    slug: null,
    path: "C:\\docs\\a.md",
    sec: "1",
  });
  assert.deepEqual(parseFolioUrl("folio://doc/guide"), { slug: "guide", path: null, sec: null });
  assert.equal(parseFolioUrl("folio://open"), null);
  assert.equal(parseFolioUrl("https://example.com"), null);
});
