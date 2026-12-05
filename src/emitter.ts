import path from "node:path";
import fs from "node:fs/promises";
import type {
  QuartzEmitterPlugin,
  BuildCtx,
  FilePath,
  FullSlug,
  ProcessedContent,
} from "@quartz-community/types";
import { joinSegments } from "@quartz-community/types";
import {
  simplifySlug,
  resolveRelative,
  isRelativeURL,
  getFileExtension,
  stripSlashes,
  endsWith,
} from "@quartz-community/utils";
import type { VFile } from "vfile";

interface Options {
  /**
   * When enabled, automatically generates redirect pages for the original
   * (case-preserving) URL of any file whose path changed due to v5's
   * lowercase slug normalization. This ensures previously indexed URLs
   * (e.g. `/Diary/My-Note`) redirect to the new canonical lowercase URL
   * (e.g. `/diary/my-note`) with proper SEO signals.
   *
   * Has no effect on case-insensitive filesystems (macOS, Windows) where
   * the server already resolves either casing to the same file.
   *
   * @default true
   */
  enableCaseRedirects: boolean;
}

const defaultOptions: Options = {
  enableCaseRedirects: true,
};

const write = async (
  ctx: BuildCtx,
  slug: FullSlug,
  ext: string,
  content: string,
): Promise<FilePath> => {
  const pathToPage = joinSegments(ctx.argv.output, slug + ext) as FilePath;
  const dir = path.dirname(pathToPage);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(pathToPage, content);
  return pathToPage;
};

// The script keeps the address's #anchor (old-url#heading → page#heading), which a meta refresh
// drops; the meta refresh is the fallback without JavaScript.
function redirectHtml(title: string, redirectUrl: string): string {
  return `<!DOCTYPE html>
<html lang="en-us">
<head>
<title>${title}</title>
<link rel="canonical" href="${redirectUrl}">
<meta name="robots" content="noindex">
<meta charset="utf-8">
<script>location.replace(${JSON.stringify(redirectUrl).replace(/</g, "\\u003c")} + location.hash)</script>
<meta http-equiv="refresh" content="0; url=${redirectUrl}">
</head>
</html>
`;
}

/**
 * Replicate the slug transforms from `slugifyPath` but preserve case.
 * This matches `@quartz-community/utils` `slugifyPath()` exactly, minus
 * the `.toLowerCase()` call.
 */
function slugifyPathPreserveCase(s: string): string {
  return s
    .split("/")
    .map((segment) =>
      segment
        .replace(/\s/g, "-")
        .replace(/&/g, "-and-")
        .replace(/%/g, "-percent")
        .replace(/\?/g, "")
        .replace(/#/g, ""),
    )
    .join("/")
    .replace(/\/$/, "");
}

/**
 * Compute the slug that `slugifyFilePath` would produce, but without
 * lowercasing. Used to find the original-case path for redirect generation.
 */
function slugifyFilePathPreserveCase(fp: FilePath): string {
  fp = stripSlashes(fp) as FilePath;
  const ext = getFileExtension(fp);
  const withoutFileExt = fp.replace(new RegExp((ext ?? "") + "$"), "");
  const finalExt = [".md", ".html", undefined].includes(ext) ? "" : (ext ?? "");
  let slug = slugifyPathPreserveCase(withoutFileExt);
  if (endsWith(slug, "_index")) {
    slug = slug.replace(/_index$/, "index");
  }
  const segments = slug.split("/");
  if (segments.length >= 2 && segments[segments.length - 1] === segments[segments.length - 2]) {
    segments[segments.length - 1] = "index";
    slug = segments.join("/");
  }
  return slug + finalExt;
}

/**
 * Detect whether the filesystem is case-insensitive by attempting to
 * stat the output directory with an altered-case path. Memoized per
 * build since the filesystem doesn't change mid-build.
 */
let _fsCaseSensitive: boolean | undefined;
async function isFsCaseSensitive(outputDir: string): Promise<boolean> {
  if (_fsCaseSensitive !== undefined) return _fsCaseSensitive;

  try {
    // Create a probe file with known casing, then check if the
    // alternate casing resolves to the same inode.
    const probeDir = path.join(outputDir, ".quartz-case-probe");
    await fs.mkdir(probeDir, { recursive: true });

    const probeLower = path.join(probeDir, "a");
    const probeUpper = path.join(probeDir, "A");

    await fs.writeFile(probeLower, "");
    try {
      await fs.access(probeUpper);
      // If "A" is accessible after writing "a", the FS is case-insensitive
      // But we need to check they're the same file (not two different files)
      const statLower = await fs.stat(probeLower);
      const statUpper = await fs.stat(probeUpper);
      _fsCaseSensitive = statLower.ino !== statUpper.ino;
    } catch {
      // "A" not found → case-sensitive
      _fsCaseSensitive = true;
    }

    // Clean up probe files
    await fs.rm(probeDir, { recursive: true, force: true });
  } catch {
    // If detection fails, assume case-sensitive (safer default: generates
    // redirect files even if they might not be needed)
    _fsCaseSensitive = true;
  }

  return _fsCaseSensitive;
}

/** Reset filesystem detection cache (used in tests). */
export function _resetFsDetectionCache(): void {
  _fsCaseSensitive = undefined;
}

/** Normalize an alias/slug for collision checks: no leading/trailing slashes, no `/index`. */
function normalizeForComparison(slug: string): string {
  const normalized = stripSlashes(path.posix.normalize(slug.replace(/\\/g, "/")));
  if (normalized === "." || normalized === "" || normalized === "index") return "";
  return normalized.replace(/\/index$/, "");
}

/** Normalized slugs of every real content page; aliases must never overwrite these. */
function collectContentSlugs(content: ProcessedContent[] | undefined): Set<string> {
  const slugs = new Set<string>();
  for (const [_tree, file] of content ?? []) {
    const slug = file.data.slug as string | undefined;
    if (slug) slugs.add(normalizeForComparison(slug));
  }
  return slugs;
}

/**
 * Where an alias puts its redirect. A relative alias (`./old`, `../x`) is resolved against the
 * page's folder. Slugs are `/`-separated on every OS, so this uses path.posix: on Windows,
 * `path.join("notes/page", "..", "./old")` is `notes\\old`, and the redirect then pointed one
 * folder too deep (`/notes/notes/page`).
 */
export function aliasTargetSlugOf(ogSlug: string, aliasTarget: string): FullSlug {
  return (
    isRelativeURL(aliasTarget)
      ? path.posix.normalize(path.posix.join(ogSlug, "..", aliasTarget))
      : aliasTarget
  ) as FullSlug;
}

/**
 * Whether an alias's redirect would be written outside the output folder: its path, with
 * backslashes as slashes and leading slashes dropped, climbs above the site root (`../x`,
 * `/../../x`, `a/../../x`). Such an alias is skipped with a warning (jackyzha0/quartz#2641).
 */
export function aliasEscapesOutput(aliasTargetSlug: string): boolean {
  const normalized = path.posix.normalize(aliasTargetSlug.replace(/\\/g, "/").replace(/^\/+/, ""));
  return normalized === ".." || normalized.startsWith("../");
}

/** Most file systems allow at most 255 bytes per file or folder name (ext4, APFS, NTFS). */
const MAX_NAME_BYTES = 255;

/**
 * Whether a redirect for this alias can't be written: a folder or file name in its path (the file
 * with `.html`) longer than 255 bytes. Counted in UTF-8 bytes, so an alias in Japanese can have
 * at most 83 characters. Writing it would fail with ENAMETOOLONG and stop every redirect after it
 * (jackyzha0/quartz#708).
 */
export function aliasTooLong(aliasTargetSlug: string): boolean {
  const segments = aliasTargetSlug.split("/");
  return segments.some(
    (segment, i) =>
      Buffer.byteLength(i === segments.length - 1 ? `${segment}.html` : segment) > MAX_NAME_BYTES,
  );
}

async function* processAliases(
  ctx: BuildCtx,
  file: VFile,
  emittedPaths: Set<string>,
  contentSlugs: Set<string>,
) {
  const fullSlug = file.data.slug! as FullSlug;
  const ogSlug = simplifySlug(fullSlug);
  const ownSlug = normalizeForComparison(fullSlug);

  for (const aliasTarget of ((file.data as Record<string, unknown>).aliases as string[]) ?? []) {
    const aliasTargetSlug = aliasTargetSlugOf(ogSlug, aliasTarget);

    if (aliasEscapesOutput(aliasTargetSlug)) {
      console.warn(
        `[AliasRedirects] Alias "${aliasTarget}" of "${fullSlug}" points outside the site; skipping redirect.`,
      );
      continue;
    }

    if (aliasTooLong(aliasTargetSlug)) {
      console.warn(
        `[AliasRedirects] Alias "${aliasTarget.slice(0, 60)}…" of "${fullSlug}" is too long for a file name (over ${MAX_NAME_BYTES} bytes); skipping redirect.`,
      );
      continue;
    }

    const aliasSlug = normalizeForComparison(aliasTargetSlug);
    // An alias/permalink equal to the page's own path would replace the page
    // with a redirect to itself (infinite redirect).
    if (aliasSlug === ownSlug) continue;
    if (contentSlugs.has(aliasSlug)) {
      console.warn(
        `[AliasRedirects] Alias "${aliasTarget}" of "${fullSlug}" collides with an existing page; skipping redirect.`,
      );
      continue;
    }

    emittedPaths.add(aliasTargetSlug);
    const redirUrl = resolveRelative(aliasTargetSlug, ogSlug);
    yield write(ctx, aliasTargetSlug, ".html", redirectHtml(ogSlug, redirUrl));
  }
}

async function* processCaseRedirects(ctx: BuildCtx, file: VFile, emittedPaths: Set<string>) {
  const data = file.data as Record<string, unknown>;
  const relativePath = data.relativePath as FilePath | undefined;
  const slug = data.slug as FullSlug | undefined;
  if (!relativePath || !slug) return;

  const caseSensitive = await isFsCaseSensitive(ctx.argv.output);
  if (!caseSensitive) return;

  const casePreservedSlug = slugifyFilePathPreserveCase(relativePath);

  if (casePreservedSlug === slug) return;

  const simplifiedSlug = simplifySlug(slug);
  const simplifiedCasePreserved = casePreservedSlug.replace(/\/index$/, "/");

  if (emittedPaths.has(casePreservedSlug) || emittedPaths.has(simplifiedCasePreserved)) return;

  emittedPaths.add(casePreservedSlug);
  const redirUrl = resolveRelative(casePreservedSlug as FullSlug, simplifiedSlug);
  yield write(ctx, casePreservedSlug as FullSlug, ".html", redirectHtml(simplifiedSlug, redirUrl));
}

export const AliasRedirects: QuartzEmitterPlugin<Partial<Options>> = (opts) => {
  const options = { ...defaultOptions, ...opts };

  return {
    name: "AliasRedirects",
    async *emit(ctx, content) {
      const emittedPaths = new Set<string>();
      const contentSlugs = collectContentSlugs(content);
      for (const [_tree, file] of content) {
        yield* processAliases(ctx, file, emittedPaths, contentSlugs);
        if (options.enableCaseRedirects) {
          yield* processCaseRedirects(ctx, file, emittedPaths);
        }
      }
    },
    async *partialEmit(ctx, content, _resources, changeEvents) {
      const emittedPaths = new Set<string>();
      const contentSlugs = collectContentSlugs(content);
      // `content` is what the filters publish; change events also carry the notes they removed
      // (drafts, …), which get no redirects, as in a full build
      const published = new Set(content.map(([, file]) => file.data.slug));
      for (const changeEvent of changeEvents) {
        if (!changeEvent.file) continue;
        if (!published.has(changeEvent.file.data.slug)) continue;
        if (changeEvent.type === "add" || changeEvent.type === "change") {
          yield* processAliases(ctx, changeEvent.file, emittedPaths, contentSlugs);
          if (options.enableCaseRedirects) {
            yield* processCaseRedirects(ctx, changeEvent.file, emittedPaths);
          }
        }
      }
    },
  };
};
