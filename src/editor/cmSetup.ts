import type React from "react";
import { EditorSelection, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import {
  snippet,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from "@codemirror/autocomplete";
import { python } from "@codemirror/lang-python";
import { cpp } from "@codemirror/lang-cpp";
import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { xml } from "@codemirror/lang-xml";
import { yaml } from "@codemirror/lang-yaml";
import { sql } from "@codemirror/lang-sql";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { powerShell } from "@codemirror/legacy-modes/mode/powershell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { haskell } from "@codemirror/legacy-modes/mode/haskell";
import { tags as t } from "@lezer/highlight";
import type { ThemeMode } from "../types";

// ── VS Code Modern Light & Dark Syntax Highlighting ──────────────────────────
const lightHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: "#AF00DB" },
  { tag: [t.controlKeyword, t.moduleKeyword], color: "#AF00DB" },
  { tag: [t.definitionKeyword, t.typeName, t.className], color: "#0000FF" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#795E26" },
  { tag: [t.variableName, t.propertyName], color: "#001080" },
  { tag: [t.string, t.special(t.string)], color: "#A31515" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#098658" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "#008000", fontStyle: "italic" },
  { tag: [t.tagName], color: "#800000" },
  { tag: [t.attributeName], color: "#E50000" },
  { tag: [t.heading], color: "#005FB8", fontWeight: "700" },
  { tag: [t.link, t.url], color: "#005FB8", textDecoration: "underline" },
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.strong], fontWeight: "700" },
  { tag: [t.meta, t.macroName], color: "#795E26" },
  { tag: [t.operator, t.punctuation], color: "#383A42" },
]);

const darkHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: "#569CD6" },
  { tag: [t.controlKeyword, t.moduleKeyword], color: "#C586C0" },
  { tag: [t.definitionKeyword, t.typeName, t.className], color: "#4EC9B0" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#DCDCAA" },
  { tag: [t.variableName, t.propertyName], color: "#9CDCFE" },
  { tag: [t.string, t.special(t.string)], color: "#CE9178" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#B5CEA8" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "#6A9955", fontStyle: "italic" },
  { tag: [t.tagName], color: "#569CD6" },
  { tag: [t.attributeName], color: "#9CDCFE" },
  { tag: [t.heading], color: "#569CD6", fontWeight: "700" },
  { tag: [t.link, t.url], color: "#3794FF", textDecoration: "underline" },
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.strong], fontWeight: "700" },
  { tag: [t.meta, t.macroName], color: "#C586C0" },
  { tag: [t.operator, t.punctuation], color: "#D4D4D4" },
]);

export function getEditorThemeExtension(mode: ThemeMode): Extension {
  return [
    EditorView.theme(
      {
        "&": {
          color: "var(--text)",
          backgroundColor: "var(--bg-editor)",
        },
        ".cm-content": {
          caretColor: "var(--cm-cursor)",
        },
        ".cm-cursor, .cm-dropCursor": {
          borderLeftColor: "var(--cm-cursor)",
        },
        "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
          {
            backgroundColor: "var(--cm-selection)",
          },
      },
      { dark: mode === "dark" },
    ),
    syntaxHighlighting(mode === "dark" ? darkHighlight : lightHighlight),
  ];
}

// ── Language Resolver ────────────────────────────────────────────────────────
export interface LangInfo {
  label: string;
  extension: Extension | null;
}

export function getLanguageForExt(extRaw: string): LangInfo {
  const ext = extRaw.toLowerCase().replace(/^\./, "");
  switch (ext) {
    case "py":
      return { label: "Python", extension: python() };
    case "c":
    case "cpp":
    case "cc":
    case "cxx":
    case "h":
    case "hpp":
      return { label: "C/C++", extension: cpp() };
    case "js":
      return { label: "JavaScript", extension: javascript() };
    case "jsx":
      return { label: "JSX", extension: javascript({ jsx: true }) };
    case "ts":
      return { label: "TypeScript", extension: javascript({ typescript: true }) };
    case "tsx":
      return { label: "TSX", extension: javascript({ jsx: true, typescript: true }) };
    case "md":
    case "markdown":
      return { label: "Markdown", extension: markdown() };
    case "json":
    case "jsonl":
      return { label: "JSON", extension: json() };
    case "html":
    case "htm":
      return { label: "HTML", extension: html() };
    case "css":
      return { label: "CSS", extension: css() };
    case "xml":
    case "svg":
      return { label: "XML", extension: xml() };
    case "yaml":
    case "yml":
      return { label: "YAML", extension: yaml() };
    case "sql":
      return { label: "SQL", extension: sql() };
    case "tex":
    case "bib":
    case "cls":
    case "sty":
      return { label: "LaTeX", extension: StreamLanguage.define(stex) };
    case "sh":
    case "bash":
    case "zsh":
      return { label: "Shell", extension: StreamLanguage.define(shell) };
    case "ps1":
    case "psm1":
      return { label: "PowerShell", extension: StreamLanguage.define(powerShell) };
    case "toml":
      return { label: "TOML", extension: StreamLanguage.define(toml) };
    case "hs":
      return { label: "Haskell", extension: StreamLanguage.define(haskell) };
    case "csv":
      return { label: "CSV", extension: null };
    case "tsv":
      return { label: "TSV", extension: null };
    default:
      return { label: ext ? ext.toUpperCase() : "Plain Text", extension: null };
  }
}

// ── Snippet Conversion & Smart Pair Editing ──────────────────────────────────
export function vscodeSnippetToCm(tpl: string): string {
  return tpl
    .replace(/\$0\b/g, "${0}")
    .replace(/\$(\d+)\b/g, "${$1}");
}

export function insertCmSnippet(view: EditorView, vsSnippet: string): void {
  const sel = view.state.selection.main;
  snippet(vscodeSnippetToCm(vsSnippet))(view, null, sel.from, sel.to);
  view.focus();
}

export function smartPair(view: EditorView, left: string, right: string): boolean {
  const tr = view.state.changeByRange((range) => {
    if (range.empty) {
      const insert = left + right;
      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(range.from + left.length),
      };
    }
    const selected = view.state.sliceDoc(range.from, range.to);
    const insert = left + selected + right;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: EditorSelection.range(range.from + left.length, range.from + left.length + selected.length),
    };
  });
  view.dispatch(tr);
  return true;
}

// ── Lazy-Loaded User LaTeX / Markdown Data (`local.latex-md-tools`) ──────────
export interface QuickFormulaTemplate {
  label: string;
  detail: string;
  snippet: string;
}

interface RawLatexCmd {
  name: string;
  detail: string;
}

const LATEX_PRIORITY = [
  "theta", "alpha", "beta", "gamma", "delta", "epsilon", "lambda", "mu", "sigma", "pi",
  "omega", "phi", "psi", "rho", "tau", "frac", "sqrt", "sum", "prod", "int", "iint",
  "iiint", "lim", "log", "ln", "exp", "sin", "cos", "tan", "max", "min", "argmax", "argmin",
  "vec", "hat", "bar", "overline", "mathbb", "mathbf", "mathcal", "mathrm", "text", "begin",
  "left", "right", "times", "cdot", "pm", "leq", "geq", "neq", "approx", "infty", "partial",
  "nabla",
];
const LATEX_PRIORITY_MAP = new Map(LATEX_PRIORITY.map((name, i) => [name, 90 - i]));

interface LoadedLatexBundle {
  latexCompletions: Completion[];
  quickTemplates: QuickFormulaTemplate[];
  slashCompletions: Completion[];
}

let latexBundlePromise: Promise<LoadedLatexBundle> | null = null;

function buildSlashCompletions(quickTemplates: QuickFormulaTemplate[]): Completion[] {
  const byHint = (needle: string): string | undefined =>
    quickTemplates.find((q) => q.label.toLowerCase().includes(needle))?.snippet;

  const defs: Array<{ label: string; detail: string; tpl: string; boost?: number }> = [
    { label: "/code", detail: "代码块", tpl: "```${1:text}\n${0}\n```", boost: 40 },
    { label: "/py", detail: "Python 代码块", tpl: "```python\n${0}\n```", boost: 39 },
    { label: "/cpp", detail: "C++ 代码块", tpl: "```cpp\n${0}\n```", boost: 38 },
    { label: "/math", detail: "独立公式 $$...$$", tpl: byHint("独立公式") ?? "$$\n${1}\n$$", boost: 37 },
    { label: "/aligned", detail: "aligned 多行推导", tpl: byHint("aligned") ?? "$$\n\\begin{aligned}\n\t${1:y} &= ${2:f(x)}\n\\end{aligned}\n$$", boost: 36 },
    { label: "/pmatrix", detail: "pmatrix 圆括号矩阵", tpl: byHint("pmatrix") ?? "$$\n\\begin{pmatrix}\n\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}\n\\end{pmatrix}\n$$", boost: 35 },
    { label: "/bmatrix", detail: "bmatrix 方括号矩阵", tpl: byHint("bmatrix") ?? "$$\n\\begin{bmatrix}\n\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}\n\\end{bmatrix}\n$$", boost: 34 },
    { label: "/vmatrix", detail: "vmatrix 行列式", tpl: byHint("vmatrix") ?? "$$\n\\begin{vmatrix}\n\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}\n\\end{vmatrix}\n$$", boost: 33 },
    { label: "/cases", detail: "cases 分段函数", tpl: byHint("cases") ?? "$$\n${1:f}(x) = \\begin{cases}\n\t${2:a}, & ${3:x > 0}\n\\end{cases}\n$$", boost: 32 },
    { label: "/table", detail: "Markdown 表格", tpl: "| ${1:Col 1} | ${2:Col 2} | ${3:Col 3} |\n| --- | --- | --- |\n| ${4:val} | ${5:val} | ${6:val} |", boost: 31 },
    { label: "/h1", detail: "一级标题", tpl: "# ${1:Heading}$0", boost: 30 },
    { label: "/h2", detail: "二级标题", tpl: "## ${1:Heading}$0", boost: 29 },
    { label: "/h3", detail: "三级标题", tpl: "### ${1:Heading}$0", boost: 28 },
    { label: "/quote", detail: "引用块", tpl: "> ${1:Quote}$0", boost: 27 },
    { label: "/todo", detail: "待办列表项", tpl: "- [ ] ${1:Task}$0", boost: 26 },
    { label: "/sum", detail: "求和公式", tpl: byHint("求和") ?? "\\sum_{${1:i=1}}^{${2:n}} ${3:a_i}$0", boost: 24 },
    { label: "/int", detail: "积分公式", tpl: byHint("积分") ?? "\\int_{${1:a}}^{${2:b}} ${3:f(x)}\\,dx$0", boost: 23 },
    { label: "/vec", detail: "向量 \\vec", tpl: byHint("向量") ?? "\\vec{${1:v}}$0", boost: 22 },
  ];

  return defs.map((d) =>
    snippetCompletion(vscodeSnippetToCm(d.tpl), {
      label: d.label,
      detail: d.detail,
      type: "snippet",
      boost: d.boost,
    }),
  );
}

function loadLatexBundle(): Promise<LoadedLatexBundle> {
  if (!latexBundlePromise) {
    latexBundlePromise = Promise.all([
      import("./latexData/commands.json"),
      import("./latexData/command-templates.json"),
      import("./latexData/quick-templates.json"),
    ]).then(([cmdsMod, tplsMod, quickMod]) => {
      const rawCmds = cmdsMod.default as RawLatexCmd[];
      const rawTpls = tplsMod.default as Record<string, string>;
      const quickTemplates = quickMod.default as QuickFormulaTemplate[];

      const seen = new Set<string>();
      const latexCompletions: Completion[] = [];

      const pushCmd = (name: string, detailRaw: string) => {
        if (!name || seen.has(name)) return;
        seen.add(name);
        const tpl = rawTpls[name];
        const prio = LATEX_PRIORITY_MAP.get(name);
        const boost = (prio ?? 0) + (tpl ? 10 : 0);
        const detail = detailRaw ? `${detailRaw} · KaTeX` : "KaTeX";
        const label = `\\${name}`;
        if (tpl) {
          latexCompletions.push(
            snippetCompletion(vscodeSnippetToCm(tpl), {
              label,
              detail,
              type: "snippet",
              boost,
            }),
          );
        } else {
          latexCompletions.push({
            label,
            detail,
            type: "constant",
            boost,
          });
        }
      };

      for (const item of rawCmds) {
        pushCmd(item.name, item.detail);
      }
      for (const name of Object.keys(rawTpls)) {
        pushCmd(name, "");
      }

      return {
        latexCompletions,
        quickTemplates,
        slashCompletions: buildSlashCompletions(quickTemplates),
      };
    });
  }
  return latexBundlePromise;
}

export async function loadQuickTemplates(): Promise<QuickFormulaTemplate[]> {
  const bundle = await loadLatexBundle();
  return bundle.quickTemplates;
}

// ── Language Snippets (Python / C++) ─────────────────────────────────────────
const PYTHON_SNIPPETS: Completion[] = [
  snippetCompletion("def ${name}(${args}):\n    ${pass}", { label: "def", detail: "function", type: "keyword", boost: 20 }),
  snippetCompletion("class ${Name}:\n    def __init__(self${, args}):\n        ${pass}", {
    label: "class",
    detail: "class",
    type: "keyword",
    boost: 20,
  }),
  snippetCompletion('if __name__ == "__main__":\n    ${main()}', { label: "ifmain", detail: "entrypoint", type: "snippet", boost: 18 }),
  snippetCompletion("import numpy as np", { label: "impnp", detail: "numpy", type: "snippet", boost: 18 }),
  snippetCompletion("import torch\nimport torch.nn as nn", { label: "imptorch", detail: "PyTorch", type: "snippet", boost: 18 }),
  snippetCompletion("import matplotlib.pyplot as plt", { label: "impplt", detail: "matplotlib", type: "snippet", boost: 18 }),
  snippetCompletion("import pandas as pd", { label: "imppd", detail: "pandas", type: "snippet", boost: 18 }),
  snippetCompletion("with open(${path}, 'r', encoding='utf-8') as f:\n    ${data = f.read()}", {
    label: "withopen",
    detail: "file read",
    type: "snippet",
    boost: 16,
  }),
  snippetCompletion("torch.tensor(${data}, dtype=torch.float32)", { label: "torch.tensor", detail: "PyTorch", type: "function", boost: 15 }),
  snippetCompletion("torch.no_grad()", { label: "torch.no_grad", detail: "PyTorch", type: "function", boost: 15 }),
  snippetCompletion("nn.Linear(${in_features}, ${out_features})", { label: "nn.Linear", detail: "PyTorch", type: "class", boost: 15 }),
  snippetCompletion("nn.Module", { label: "nn.Module", detail: "PyTorch", type: "class", boost: 15 }),
  snippetCompletion("np.array(${obj})", { label: "np.array", detail: "numpy", type: "function", boost: 15 }),
  snippetCompletion("np.zeros((${shape}))", { label: "np.zeros", detail: "numpy", type: "function", boost: 15 }),
  snippetCompletion("np.linspace(${start}, ${stop}, ${num})", { label: "np.linspace", detail: "numpy", type: "function", boost: 15 }),
  ...[
    "async", "await", "break", "continue", "elif", "else", "enumerate", "except",
    "finally", "for", "from", "import", "isinstance", "lambda", "len", "list",
    "dict", "set", "tuple", "print", "range", "return", "super", "try", "while", "with", "yield", "zip",
  ].map((kw): Completion => ({ label: kw, detail: "Python", type: "keyword", boost: 12 })),
];

const CPP_SNIPPETS: Completion[] = [
  snippetCompletion("#include <${iostream}>", { label: "#include", detail: "header", type: "keyword", boost: 20 }),
  snippetCompletion("int main(int argc, char* argv[]) {\n    ${}\n    return 0;\n}", {
    label: "main",
    detail: "entrypoint",
    type: "snippet",
    boost: 18,
  }),
  snippetCompletion("for (size_t ${i} = 0; ${i} < ${n}; ++${i}) {\n    ${}\n}", {
    label: "fori",
    detail: "loop",
    type: "snippet",
    boost: 18,
  }),
  snippetCompletion("std::vector<${int}> ${v};", { label: "std::vector", detail: "STL", type: "class", boost: 16 }),
  snippetCompletion("std::unordered_map<${K}, ${V}> ${m};", { label: "std::unordered_map", detail: "STL", type: "class", boost: 16 }),
  snippetCompletion("std::string ${s};", { label: "std::string", detail: "STL", type: "class", boost: 16 }),
  snippetCompletion("std::cout << ${val} << std::endl;", { label: "std::cout", detail: "STL", type: "function", boost: 16 }),
  snippetCompletion("std::unique_ptr<${T}>", { label: "std::unique_ptr", detail: "STL", type: "class", boost: 15 }),
  snippetCompletion("std::shared_ptr<${T}>", { label: "std::shared_ptr", detail: "STL", type: "class", boost: 15 }),
  ...["auto", "const", "constexpr", "nullptr", "namespace", "struct", "class", "template", "typename", "virtual", "override", "return"].map(
    (kw): Completion => ({ label: kw, detail: "C++", type: "keyword", boost: 12 }),
  ),
];

function createStaticSource(options: Completion[], pattern: RegExp): CompletionSource {
  return (ctx: CompletionContext): CompletionResult | null => {
    const word = ctx.matchBefore(pattern);
    if (!word || (word.from === word.to && !ctx.explicit)) return null;
    return { from: word.from, options };
  };
}

export function extractWords(content: string): string[] {
  const seen = new Set<string>();
  const re = /[A-Za-z_][A-Za-z0-9_-]{1,40}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    seen.add(m[0]);
    if (seen.size >= 450) break;
  }
  return Array.from(seen);
}

// VS Code-style wordBasedSuggestions (current document + other open files, deduplicated)
function createWordCompletionSource(
  reservedLabels: Set<string>,
  openWordsRef?: React.MutableRefObject<Map<string, string[]>>,
  currentFilePath?: string,
): CompletionSource {
  return (ctx: CompletionContext): CompletionResult | null => {
    const word = ctx.matchBefore(/[A-Za-z_][A-Za-z0-9_-]{1,}$/);
    if (!word) return null;
    if (word.to - word.from < 2 && !ctx.explicit) return null;
    // Skip right after `\` or `/` so LaTeX/slash completions stay clean
    if (word.from > 0) {
      const prevCh = ctx.state.sliceDoc(word.from - 1, word.from);
      if (prevCh === "\\" || prevCh === "/") return null;
    }

    const docText = ctx.state.doc.toString();
    const curPos = ctx.pos;
    const localDist = new Map<string, number>();
    const re = /[A-Za-z_][A-Za-z0-9_-]{1,40}/g;
    let m: RegExpExecArray | null;

    while ((m = re.exec(docText)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      // Exclude the exact word currently being typed at the cursor
      if (start === word.from && end === word.to) continue;
      const token = m[0];
      if (reservedLabels.has(token)) continue;
      const dist = Math.abs(start - curPos);
      const prev = localDist.get(token);
      if (prev === undefined || dist < prev) {
        localDist.set(token, dist);
      }
      if (localDist.size >= 500) break;
    }

    const options: Completion[] = [];
    const emitted = new Set<string>(reservedLabels);

    for (const [token, dist] of localDist.entries()) {
      emitted.add(token);
      const proximityBoost = -Math.min(8, Math.floor(dist / 600)) - 1;
      options.push({
        label: token,
        type: "text",
        detail: "当前文件",
        boost: proximityBoost,
      });
    }

    if (openWordsRef) {
      for (const [filePath, words] of openWordsRef.current.entries()) {
        if (currentFilePath && filePath === currentFilePath) continue;
        for (const token of words) {
          if (emitted.has(token)) continue;
          emitted.add(token);
          options.push({
            label: token,
            type: "text",
            detail: "已打开文件",
            boost: -15,
          });
          if (options.length >= 800) break;
        }
        if (options.length >= 800) break;
      }
    }

    if (options.length === 0) return null;
    return {
      from: word.from,
      options,
      validFor: /^[A-Za-z_][A-Za-z0-9_-]*$/,
    };
  };
}

export function buildCompletionSources(
  extRaw: string,
  openWordsRef?: React.MutableRefObject<Map<string, string[]>>,
  currentFilePath?: string,
): CompletionSource[] {
  const ext = extRaw.toLowerCase().replace(/^\./, "");
  const sources: CompletionSource[] = [];
  const reservedLabels = new Set<string>();

  if (ext === "py" || ext === "ipynb") {
    PYTHON_SNIPPETS.forEach((c) => reservedLabels.add(c.label));
    sources.push(createStaticSource(PYTHON_SNIPPETS, /[\w.]+$/));
  } else if (["c", "cpp", "cc", "cxx", "h", "hpp"].includes(ext)) {
    CPP_SNIPPETS.forEach((c) => reservedLabels.add(c.label));
    sources.push(createStaticSource(CPP_SNIPPETS, /[#\w:]+$/));
  } else if (["tex", "bib", "cls", "sty", "md", "markdown"].includes(ext)) {
    // Pre-warm lazy chunk immediately when a MD/TeX editor initializes
    void loadLatexBundle();

    // `\` LaTeX / KaTeX commands from user's full commands.json + command-templates.json
    sources.push(async (ctx: CompletionContext): Promise<CompletionResult | null> => {
      const m = ctx.matchBefore(/\\[A-Za-z]*$/);
      if (!m) return null;
      const bundle = await loadLatexBundle();
      return {
        from: m.from,
        options: bundle.latexCompletions,
        validFor: /^\\[A-Za-z]*$/,
      };
    });

    // `/` Markdown slash commands
    if (ext === "md" || ext === "markdown") {
      sources.push(async (ctx: CompletionContext): Promise<CompletionResult | null> => {
        const m = ctx.matchBefore(/(?:^|\s)\/[A-Za-z0-9_-]*$/);
        if (!m) return null;
        const slashOffset = m.text.indexOf("/");
        const from = m.from + slashOffset;
        const bundle = await loadLatexBundle();
        return {
          from,
          options: bundle.slashCompletions,
          validFor: /^\/[A-Za-z0-9_-]*$/,
        };
      });
    }
  }

  sources.push(createWordCompletionSource(reservedLabels, openWordsRef, currentFilePath));
  return sources;
}
