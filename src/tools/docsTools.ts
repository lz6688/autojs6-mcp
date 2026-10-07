import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { RegisteredTool } from "../lib/mcp.js";
import { textResult } from "../lib/mcp.js";

// docs/ sits at the package root. From dist/tools/docsTools.js (or src/tools/docsTools.ts)
// `../../docs/` resolves to the same place in both build and dev.
const docsRoot = fileURLToPath(new URL("../../docs/", import.meta.url));

// Navigation/aggregator pages that aren't API modules.
const SKIP_FILES = new Set(["404.html", "all.html", "coverpage.html", "sidebar.html", "index.html"]);

const MAX_FULL_TEXT = 12000;
const MAX_SNIPPET = 400;

interface DocSection {
  anchor: string; // e.g. "app_app_launchpackage_packagename"
  signature: string; // e.g. "app.launchPackage(packageName)"
  text: string; // stripped body of the section
}

interface DocModule {
  module: string;
  title: string;
  text: string; // full stripped text
  sections: DocSection[];
}

const cache = new Map<string, DocModule>();

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripHtml(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function loadModule(module: string): DocModule | null {
  const cached = cache.get(module);
  if (cached) return cached;
  const file = path.join(docsRoot, `${module}.html`);
  if (!existsSync(file)) return null;

  const raw = readFileSync(file, "utf8");
  const titleMatch = raw.match(/<title>([^<]+)<\/title>/);
  const title = titleMatch ? decodeEntities(titleMatch[1]).trim() : module;

  // Each API method is introduced by an <h2>...<a class="mark" id="...">#</a>...</h2>.
  // Split the file into sections at those marked heading boundaries.
  // Hand-written pages (e.g. ime.html, yolo.html) instead use plain
  // <h3 id="...">signature</h3> headings with no anchor child — fall back to
  // id-bearing h2/h3 within the content area so those modules stay searchable.
  const marks: { anchor: string; signature: string; end: number }[] = [];
  const h2Regex = /<h2[^>]*>([\s\S]*?)<a[^>]*class="mark"[^>]*id="([^"]+)"[^>]*>[\s\S]*?<\/h2>/gi;
  let m: RegExpExecArray | null;
  while ((m = h2Regex.exec(raw)) !== null) {
    marks.push({
      anchor: m[2],
      signature: stripHtml(m[1]),
      end: m.index + m[0].length,
    });
  }

  if (marks.length === 0) {
    // Heading text and its id can appear in either order, so scan each heading
    // tag once and pull the id/body out of it independently.
    const apicontent = raw.indexOf('id="apicontent"');
    const body = apicontent === -1 ? raw : raw.slice(apicontent);
    const offset = apicontent === -1 ? 0 : apicontent;
    const headingRegex = /<h([23])([^>]*)>([\s\S]*?)<\/h\1>/gi;
    while ((m = headingRegex.exec(body)) !== null) {
      const idMatch = m[2].match(/\bid="([^"]+)"/);
      if (!idMatch || idMatch[1] === "toc") continue;
      const inner = m[3].replace(/<a[^>]*class="mark"[^>]*>[\s\S]*?<\/a>/gi, "");
      marks.push({
        anchor: idMatch[1],
        signature: stripHtml(inner),
        end: offset + m.index + m[0].length,
      });
    }
  }

  const sections: DocSection[] = [];
  for (let i = 0; i < marks.length; i++) {
    const nextStart = i + 1 < marks.length ? raw.indexOf("<h2", marks[i].end) : raw.length;
    const bodyEnd = nextStart === -1 ? raw.length : nextStart;
    sections.push({
      anchor: marks[i].anchor,
      signature: marks[i].signature,
      text: stripHtml(raw.slice(marks[i].end, bodyEnd)),
    });
  }

  const mod: DocModule = { module, title, text: stripHtml(raw), sections };
  cache.set(module, mod);
  return mod;
}

function listModuleNames(): string[] {
  const out: string[] = [];
  for (const f of readdirSync(docsRoot)) {
    if (!f.endsWith(".html") || SKIP_FILES.has(f)) continue;
    out.push(f.slice(0, -5));
  }
  return out.sort();
}

interface SearchResult {
  module: string;
  title: string;
  anchor: string;
  signature: string;
  snippet: string;
  score: number;
}

function searchDocs(query: string, limit: number): SearchResult[] {
  const q = query.toLowerCase().trim();
  if (!q) return [];
  const results: SearchResult[] = [];
  for (const module of listModuleNames()) {
    const mod = loadModule(module);
    if (!mod) continue;
    const moduleHit = module.toLowerCase().includes(q);
    let moduleHasHit = false;
    for (const sec of mod.sections) {
      const sigHit = sec.signature.toLowerCase().includes(q);
      const textHit = sec.text.toLowerCase().includes(q);
      if (!sigHit && !textHit && !moduleHit) continue;
      moduleHasHit = true;
      const score = (sigHit ? 4 : 0) + (textHit ? 1 : 0) + (moduleHit ? 2 : 0);
      // The per-module TOC section (signature starts with "目录") is rarely the
      // result the caller wants; demote it so real method sections rank first.
      const tocPenalty = sec.signature.startsWith("目录") ? -5 : 0;
      results.push({
        module,
        title: mod.title,
        anchor: sec.anchor,
        signature: sec.signature,
        snippet: sec.text.slice(0, MAX_SNIPPET),
        score: score + tocPenalty,
      });
    }
    // Query matched the module name but no section body — return a module-level pointer.
    if (moduleHit && !moduleHasHit) {
      results.push({
        module,
        title: mod.title,
        anchor: "",
        signature: "",
        snippet: mod.text.slice(0, MAX_SNIPPET),
        score: 3,
      });
    }
  }
  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

const searchSchema = z.object({
  query: z.string().min(1),
  limit: z.number().int().min(1).max(50).optional().default(8),
});

const readSchema = z.object({
  module: z.string().min(1),
  anchor: z.string().min(1).optional(),
});

const DOC_HINT =
  "编写或调试脚本前，应先调用 search_docs / read_doc 查阅 docs/ 中的 AutoJs6 API 文档，按文档中的签名与示例编写，不要凭记忆臆测 API。";

export function createDocsTools(): RegisteredTool[] {
  return [
    {
      definition: {
        name: "list_docs",
        description:
          "列出 docs/ 中所有可用的 AutoJs6 API 文档模块（如 app、device、floaty、automator、image、ocr、ui、global、http、shell 等）。返回每个模块的 module 名与标题。",
        inputSchema: { type: "object", properties: {} },
      },
      handler: async () => {
        const modules = listModuleNames().map((module) => {
          const mod = loadModule(module);
          return { module, title: mod?.title ?? module };
        });
        return textResult({ success: true, count: modules.length, modules });
      },
    },
    {
      definition: {
        name: "search_docs",
        description:
          "在 AutoJs6 API 文档中搜索关键词，返回命中的方法签名与片段。query 可为模块名（app）、方法名（launchPackage）、或中文关键词（悬浮窗）。优先用此工具确认 API 签名与示例，再编写脚本。",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "搜索关键词（模块名 / 方法名 / 中文词）。" },
            limit: { type: "number", description: "最多返回多少条结果，默认 8。" },
          },
          required: ["query"],
        },
      },
      handler: async (args) => {
        const parsed = searchSchema.parse(args);
        const results = searchDocs(parsed.query, parsed.limit);
        return textResult({ success: true, query: parsed.query, count: results.length, results });
      },
    },
    {
      definition: {
        name: "read_doc",
        description:
          "读取某个 AutoJs6 API 文档模块的纯文本内容。给定 anchor 时只返回该锚点对应的方法段落（签名 + 参数说明 + 示例）；不给 anchor 时返回整篇（过长会截断并提示用 search_docs / anchor 精确定位）。",
        inputSchema: {
          type: "object",
          properties: {
            module: { type: "string", description: "模块名，如 app、device、floaty。" },
            anchor: {
              type: "string",
              description: "方法锚点 id（如 app_app_launchpackage_packagename），可选；用于读取单个方法段落。",
            },
          },
          required: ["module"],
        },
      },
      handler: async (args) => {
        const parsed = readSchema.parse(args);
        const mod = loadModule(parsed.module);
        if (!mod) {
          return textResult({ success: false, error: `Module not found: ${parsed.module}` });
        }
        if (parsed.anchor) {
          const sec = mod.sections.find((s) => s.anchor === parsed.anchor);
          if (!sec) {
            return textResult({
              success: false,
              module: parsed.module,
              error: `Anchor not found: ${parsed.anchor}`,
              hint: "可用 search_docs 查找正确的方法锚点。",
            });
          }
          return textResult({
            success: true,
            module: parsed.module,
            title: mod.title,
            anchor: sec.anchor,
            signature: sec.signature,
            content: sec.text,
          });
        }
        const truncated = mod.text.length > MAX_FULL_TEXT;
        return textResult({
          success: true,
          module: parsed.module,
          title: mod.title,
          sectionCount: mod.sections.length,
          truncated,
          content: truncated ? mod.text.slice(0, MAX_FULL_TEXT) : mod.text,
          hint: truncated
            ? "文档过长已截断。请用 search_docs 定位方法，再用 read_doc + anchor 读取完整段落。"
            : undefined,
        });
      },
    },
  ];
}

// Exported for use by other toolsets that want to append the same hint to their descriptions.
export const docsHint = DOC_HINT;
