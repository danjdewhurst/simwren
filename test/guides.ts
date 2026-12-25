import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { posix } from "node:path";
import GithubSlugger from "github-slugger";
import { marked } from "marked";

export interface Snippet {
  source: string;
  kind: string;
  language: string;
  code: string;
}

const languages: Record<string, string[]> = {
  ts: ["sdk", "balance", "replay", "host", "project", "fragment"],
  sh: [
    "upgrade",
    "recover",
    "starter",
    "counter",
    "create",
    "checkout",
    "install",
    "mcp",
    "export",
    "privileged",
    "manual",
    "fragment",
  ],
  json: ["data", "output", "fragment"],
  ini: ["manual"],
  text: ["fragment"],
  diff: ["output"],
  html: ["fragment"],
  obj: ["data"],
};

export function scan(file: string, markdown: string, classify = true) {
  const links: string[] = [];
  const headings = new Set<string>();
  const headingLinks = new Map<string, string>();
  const slugger = new GithubSlugger();
  const snippets: Snippet[] = [];
  let kind = "";
  marked.walkTokens(marked.lexer(markdown), token => {
    if (token.type === "space") return;
    if (token.type === "html") {
      for (const match of token.text.matchAll(/\b(?:href|src)=["']([^"']+)["']/gi))
        links.push(match[1] ?? "");
      const marker = token.text.trim().match(/^<!-- guide: (\w+) -->$/);
      if (marker && classify) {
        assert(!kind, file + ": duplicate guide marker");
        kind = marker[1] ?? "";
        return;
      }
    }
    if (token.type === "link" || token.type === "image") links.push(token.href);
    if (token.type === "heading") {
      // A linked heading gets its GitHub anchor from the visible label, without the URL.
      const first = token.tokens?.[0];
      const link = token.tokens?.length === 1 && first?.type === "link" ? first : undefined;
      const anchor = slugger.slug(link?.text ?? token.text);
      headings.add(anchor);
      if (link) headingLinks.set(anchor, link.href);
    }
    if (token.type === "code" && classify) {
      const source = file + " block " + (snippets.length + 1);
      const language = token.lang ?? "";
      assert(languages[language]?.includes(kind), source + ": add a valid guide marker for " + language);
      if (language === "json" && kind !== "fragment") JSON.parse(token.text);
      snippets.push({ source, kind, language, code: token.text });
      kind = "";
    }
    assert(!kind, file + ": orphan guide marker");
  });
  assert(!kind, file + ": orphan guide marker");
  return { links, headings, headingLinks, snippets };
}

export function inventory(shipped?: Set<string>) {
  const files = shipped
    ? [...shipped].filter(file => file.endsWith(".md"))
    : [
        "README.md",
        "ROADMAP.md",
        "ARCHITECTURE.md",
        ...globSync(["docs/**/*.md", "examples/**/*.md", "templates/**/*.md"], {
          exclude: ["**/node_modules/**"],
        }),
      ];
  const pages = new Map(files.map(file => [file, scan(file, readFileSync(file, "utf8"), !shipped)]));
  checkLinks(pages, shipped);
  return [...pages.values()].flatMap(page => page.snippets);
}

export function checkLinks(pages: Map<string, ReturnType<typeof scan>>, shipped?: Set<string>) {
  for (const [file, page] of pages) {
    for (const href of page.links) {
      const link =
        !shipped && file === "docs/examples.md"
          ? href.replace("https://github.com/danjdewhurst/simwren/blob/main/", "../")
          : href;
      if (/^[a-z][a-z+.-]*:/i.test(link)) continue;
      const [path = "", anchor] = link.split("#");
      const target = path
        ? posix.join(posix.dirname(file), decodeURIComponent(path.split("?")[0] ?? ""))
        : file;
      const message = file + ": broken link " + link;
      assert(shipped ? shipped.has(target) : existsSync(target), message);
      if (anchor && target.endsWith(".md")) {
        const doc = pages.get(target) ?? scan(target, readFileSync(target, "utf8"), false);
        assert(doc.headings.has(decodeURIComponent(anchor)), message);
      }
    }
  }
}

const main = process.argv[1];
if (main && existsSync(main) && realpathSync(main) === realpathSync(fileURLToPath(import.meta.url))) {
  for (const { source, kind, language } of inventory()) console.log(source, language, kind);
}
