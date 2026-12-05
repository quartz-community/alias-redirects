import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VFile } from "vfile";
import type { Root } from "hast";
import type { BuildCtx, FilePath, FullSlug, ProcessedContent } from "@quartz-community/types";
import { AliasRedirects, _resetFsDetectionCache } from "../src/index.js";
import { aliasEscapesOutput, aliasTargetSlugOf, aliasTooLong } from "../src/emitter.js";

function makeBuildCtx(outputDir: string): BuildCtx {
  return {
    buildId: "test-build",
    argv: {
      directory: "content",
      verbose: false,
      output: outputDir,
      serve: false,
      watch: false,
      port: 8080,
      wsPort: 3001,
    },
    cfg: {
      configuration: {},
      plugins: { transformers: [], filters: [], emitters: [], pageTypes: [] },
    },
    allSlugs: [],
    allFiles: [],
    incremental: false,
  } as unknown as BuildCtx;
}

function makeFile(opts: { slug: string; relativePath: string; aliases?: string[] }): VFile {
  const file = new VFile("");
  file.data.slug = opts.slug as FullSlug;
  (file.data as Record<string, unknown>).relativePath = opts.relativePath as FilePath;
  if (opts.aliases) {
    (file.data as Record<string, unknown>).aliases = opts.aliases;
  }
  return file;
}

function makeContent(file: VFile): ProcessedContent {
  const tree: Root = { type: "root", children: [] };
  return [tree, file];
}

async function collectEmitted(
  gen: AsyncGenerator<FilePath> | Promise<FilePath[]>,
): Promise<FilePath[]> {
  if (Symbol.asyncIterator in (gen as object)) {
    const results: FilePath[] = [];
    for await (const fp of gen as AsyncGenerator<FilePath>) {
      results.push(fp);
    }
    return results;
  }
  return gen as Promise<FilePath[]>;
}

describe("AliasRedirects", () => {
  let tmpDir: string;
  let ctx: BuildCtx;

  beforeEach(async () => {
    _resetFsDetectionCache();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alias-redirects-test-"));
    ctx = makeBuildCtx(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe("frontmatter alias redirects", () => {
    it("generates redirect pages for frontmatter aliases", async () => {
      const file = makeFile({
        slug: "notes/my-note",
        relativePath: "notes/my-note.md",
        aliases: ["old-url"],
      });
      const content = [makeContent(file)];
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, content, {} as never));

      expect(emitted).toHaveLength(1);
      const html = await fs.readFile(emitted[0]!, "utf-8");
      expect(html).toContain('<meta http-equiv="refresh"');
      expect(html).toContain('<link rel="canonical"');
      expect(html).toContain('<meta name="robots" content="noindex">');
    });

    it("keeps the #anchor of the address it redirects from", async () => {
      const file = makeFile({
        slug: "getting-started/upgrading",
        relativePath: "getting-started/upgrading.md",
        aliases: ["upgrading"],
      });
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, [makeContent(file)], {} as never));
      const html = await fs.readFile(emitted[0]!, "utf-8");
      expect(html).toContain(
        '<script>location.replace("./getting-started/upgrading" + location.hash)</script>',
      );
      // before the meta refresh, which drops the anchor
      expect(html.indexOf("location.replace")).toBeLessThan(html.indexOf('http-equiv="refresh"'));
    });

    it("escapes the URL for the script", async () => {
      const file = makeFile({
        slug: "a/</script>",
        relativePath: "a/</script>.md",
        aliases: ["x"],
      });
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, [makeContent(file)], {} as never));
      const html = await fs.readFile(emitted[0]!, "utf-8");
      // the script ends at its own </script>, not at one in the URL
      const script = html.match(/<script>(.*?)<\/script>/)![1]!;
      expect(script).toBe('location.replace("./a/\\u003c/script>" + location.hash)');
    });

    it("resolves relative aliases against the page's folder", async () => {
      const file = makeFile({
        slug: "a/b/page",
        relativePath: "a/b/page.md",
        aliases: ["./old", "../x"],
      });
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, [makeContent(file)], {} as never));
      const rel = emitted.map((fp) => path.relative(tmpDir, fp).split(path.sep).join("/")).sort();
      expect(rel).toEqual(["a/b/old.html", "a/x.html"]);
      const old = await fs.readFile(path.join(tmpDir, "a", "b", "old.html"), "utf-8");
      expect(old).toContain('url=../../a/b/page"');
      const x = await fs.readFile(path.join(tmpDir, "a", "x.html"), "utf-8");
      expect(x).toContain('url=../a/b/page"');
    });

    // jackyzha0/quartz#2641: a redirect written relative to the output folder with no check
    it("skips aliases that point outside the site", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const file = makeFile({
        slug: "page",
        relativePath: "page.md",
        aliases: ["../escaped", "/../../abs", "a/../../up", "..\\..\\back", "fine/../ok"],
      });
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, [makeContent(file)], {} as never));
      const rel = emitted.map((fp) => path.relative(tmpDir, fp).split(path.sep).join("/"));
      expect(rel).toEqual(["ok.html"]);
      expect(warn).toHaveBeenCalledTimes(4);
      const outside = await fs.readdir(path.dirname(tmpDir));
      expect(outside).not.toContain("escaped.html");
      expect(outside).not.toContain("abs.html");
      warn.mockRestore();
    });

    // jackyzha0/quartz#708: ENAMETOOLONG stopped the emitter, so later aliases got no redirect
    it("skips an alias too long for a file name and keeps going", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const file = makeFile({
        slug: "page",
        relativePath: "page.md",
        aliases: [`very-long-${"x".repeat(300)}`, "after"],
      });
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, [makeContent(file)], {} as never));
      const rel = emitted.map((fp) => path.relative(tmpDir, fp).split(path.sep).join("/"));
      expect(rel).toEqual(["after.html"]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("too long for a file name"));
      warn.mockRestore();
    });

    it("measures names in bytes, per folder and file name", () => {
      expect(aliasTooLong(`${"a".repeat(250)}`)).toBe(false); // 250 + ".html" = 255
      expect(aliasTooLong(`${"a".repeat(251)}`)).toBe(true);
      expect(aliasTooLong(`${"a".repeat(200)}/${"b".repeat(200)}`)).toBe(false);
      expect(aliasTooLong(`${"a".repeat(256)}/short`)).toBe(true);
      // 3 bytes per character in UTF-8: 83 × 3 + 5 = 254, 84 × 3 + 5 = 257
      expect(aliasTooLong("電".repeat(83))).toBe(false);
      expect(aliasTooLong("電".repeat(84))).toBe(true);
    });

    // Slugs are "/"-separated on every OS; path.join gave `a\\b\\old` on Windows
    it("computes relative alias targets with forward slashes", () => {
      expect(aliasTargetSlugOf("a/b/page", "./old")).toBe("a/b/old");
      expect(aliasTargetSlugOf("a/b/page", "../x")).toBe("a/x");
      expect(aliasTargetSlugOf("a/b/page", "old-url")).toBe("old-url");
    });

    it("generates multiple redirect pages for multiple aliases", async () => {
      const file = makeFile({
        slug: "notes/my-note",
        relativePath: "notes/my-note.md",
        aliases: ["old-url-1", "old-url-2"],
      });
      const content = [makeContent(file)];
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, content, {} as never));

      expect(emitted).toHaveLength(2);
    });

    it("generates no redirect pages when no aliases exist", async () => {
      const file = makeFile({
        slug: "notes/my-note",
        relativePath: "notes/my-note.md",
      });
      const content = [makeContent(file)];
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, content, {} as never));

      expect(emitted).toHaveLength(0);
    });
  });

  describe("aliases that would overwrite a page (jackyzha0/quartz#2590)", () => {
    it("skips an alias/permalink equal to the page's own slug", async () => {
      const file = makeFile({
        slug: "test-page",
        relativePath: "test-page.md",
        aliases: ["/test-page", "test-page", "test-page/", "old-url"],
      });
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, [makeContent(file)], {} as never));

      expect(emitted).toEqual([path.join(tmpDir, "old-url.html")]);
    });

    it("skips an alias equal to a folder index page's own path", async () => {
      const file = makeFile({
        slug: "docs/index",
        relativePath: "docs/index.md",
        aliases: ["/docs"],
      });
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, [makeContent(file)], {} as never));

      expect(emitted).toHaveLength(0);
    });

    it("skips and warns when an alias collides with another page", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const a = makeFile({ slug: "a", relativePath: "a.md", aliases: ["b"] });
      const b = makeFile({ slug: "b", relativePath: "b.md" });
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(
        plugin.emit(ctx, [makeContent(a), makeContent(b)], {} as never),
      );

      expect(emitted).toHaveLength(0);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('"b"'));
      warn.mockRestore();
    });
  });

  describe("case redirects", () => {
    it("generates a redirect when relativePath has uppercase characters", async () => {
      const file = makeFile({
        slug: "diary/2026-01-01",
        relativePath: "Diary/2026-01-01.md",
      });
      const content = [makeContent(file)];
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, content, {} as never));

      expect(emitted).toHaveLength(1);
      const writtenPath = emitted[0]!;
      expect(writtenPath).toContain("Diary/2026-01-01.html");

      const html = await fs.readFile(writtenPath, "utf-8");
      expect(html).toContain('<meta http-equiv="refresh"');
      expect(html).toContain('<link rel="canonical"');
      expect(html).toContain('<meta name="robots" content="noindex">');
    });

    it("does not generate a redirect when path is already lowercase", async () => {
      const file = makeFile({
        slug: "diary/2026-01-01",
        relativePath: "diary/2026-01-01.md",
      });
      const content = [makeContent(file)];
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, content, {} as never));

      expect(emitted).toHaveLength(0);
    });

    it("does not generate a redirect when enableCaseRedirects is false", async () => {
      const file = makeFile({
        slug: "diary/2026-01-01",
        relativePath: "Diary/2026-01-01.md",
      });
      const content = [makeContent(file)];
      const plugin = AliasRedirects({ enableCaseRedirects: false });
      const emitted = await collectEmitted(plugin.emit(ctx, content, {} as never));

      expect(emitted).toHaveLength(0);
    });

    it("handles uppercase in multiple path segments", async () => {
      const file = makeFile({
        slug: "my-folder/my-note",
        relativePath: "My Folder/My Note.md",
      });
      const content = [makeContent(file)];
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, content, {} as never));

      expect(emitted).toHaveLength(1);
      const writtenPath = emitted[0]!;
      expect(writtenPath).toContain("My-Folder/My-Note.html");
    });

    it("does not duplicate when alias already covers the case-preserved path", async () => {
      const file = makeFile({
        slug: "diary/note",
        relativePath: "Diary/Note.md",
        aliases: ["Diary/Note"],
      });
      const content = [makeContent(file)];
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, content, {} as never));

      expect(emitted).toHaveLength(1);
    });

    it("generates both alias and case redirect when they target different paths", async () => {
      const file = makeFile({
        slug: "diary/note",
        relativePath: "Diary/Note.md",
        aliases: ["old-diary-note"],
      });
      const content = [makeContent(file)];
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, content, {} as never));

      expect(emitted).toHaveLength(2);
    });

    it("handles special characters in path alongside case changes", async () => {
      const file = makeFile({
        slug: "notes/q-and-a",
        relativePath: "Notes/Q&A.md",
      });
      const content = [makeContent(file)];
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, content, {} as never));

      expect(emitted).toHaveLength(1);
      const writtenPath = emitted[0]!;
      expect(writtenPath).toContain("Notes/Q-and-A.html");
    });
  });

  describe("redirect HTML content", () => {
    it("contains all required SEO elements", async () => {
      const file = makeFile({
        slug: "diary/note",
        relativePath: "Diary/Note.md",
      });
      const content = [makeContent(file)];
      const plugin = AliasRedirects();
      const emitted = await collectEmitted(plugin.emit(ctx, content, {} as never));

      const html = await fs.readFile(emitted[0]!, "utf-8");
      expect(html).toContain("<!DOCTYPE html>");
      expect(html).toContain('<html lang="en-us">');
      expect(html).toContain('<link rel="canonical"');
      expect(html).toContain('<meta name="robots" content="noindex">');
      expect(html).toContain('<meta charset="utf-8">');
      expect(html).toContain('content="0; url=');
    });
  });

  describe("partialEmit", () => {
    it("generates case redirects for added files", async () => {
      const file = makeFile({
        slug: "diary/note",
        relativePath: "Diary/Note.md",
      });
      const plugin = AliasRedirects();
      const changeEvents = [{ type: "add" as const, path: "Diary/Note.md" as FilePath, file }];
      const emitted = await collectEmitted(
        plugin.partialEmit!(
          ctx,
          [makeContent(file)],
          {} as never,
          changeEvents,
        ) as AsyncGenerator<FilePath>,
      );

      expect(emitted).toHaveLength(1);
    });

    it("generates case redirects for changed files", async () => {
      const file = makeFile({
        slug: "diary/note",
        relativePath: "Diary/Note.md",
      });
      const plugin = AliasRedirects();
      const changeEvents = [{ type: "change" as const, path: "Diary/Note.md" as FilePath, file }];
      const emitted = await collectEmitted(
        plugin.partialEmit!(
          ctx,
          [makeContent(file)],
          {} as never,
          changeEvents,
        ) as AsyncGenerator<FilePath>,
      );

      expect(emitted).toHaveLength(1);
    });

    // while serving, the change events also carry notes the filters removed (drafts, …)
    it("does not generate redirects for changed notes that aren't published", async () => {
      const published = makeFile({ slug: "page", relativePath: "page.md", aliases: ["old-page"] });
      const draft = makeFile({ slug: "draft", relativePath: "draft.md", aliases: ["old-draft"] });
      const plugin = AliasRedirects({ enableCaseRedirects: false });
      const changeEvents = [
        { type: "change" as const, path: "page.md" as FilePath, file: published },
        { type: "change" as const, path: "draft.md" as FilePath, file: draft },
      ];
      const emitted = await collectEmitted(
        plugin.partialEmit!(
          ctx,
          [makeContent(published)],
          {} as never,
          changeEvents,
        ) as AsyncGenerator<FilePath>,
      );

      expect(emitted.map((fp) => path.basename(fp))).toEqual(["old-page.html"]);
    });

    it("does not generate redirects for deleted files", async () => {
      const plugin = AliasRedirects();
      const changeEvents = [
        { type: "delete" as const, path: "Diary/Note.md" as FilePath, file: undefined },
      ];
      const emitted = await collectEmitted(
        plugin.partialEmit!(ctx, [], {} as never, changeEvents) as AsyncGenerator<FilePath>,
      );

      expect(emitted).toHaveLength(0);
    });
  });
});

describe("aliasEscapesOutput", () => {
  it("is true for paths that climb above the site root", () => {
    for (const slug of ["..", "../x", "/../x", "a/../../x", "..\\x"]) {
      expect(aliasEscapesOutput(slug)).toBe(true);
    }
    for (const slug of ["x", "a/../x", "./x", "a/..x", "..x/y"]) {
      expect(aliasEscapesOutput(slug)).toBe(false);
    }
  });
});
