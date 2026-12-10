export interface PageTemplate {
  id: string;
  key: string;
  version: number;
  title: string;
}

export interface PageModelDecision {
  status: "classified" | "needs_template";
  selected?: { templateId: string; templateKey: string; version: number; confidence: number };
  suggestions: Array<{ templateId: string; templateKey: string; version: number; confidence: number }>;
}

export type PageLabel =
  | {
    page: number;
    kind: "template";
    source: "heading" | "model";
    templateId: string;
    templateKey: string;
    templateVersion: number;
    confidence: number;
    suggestions: PageModelDecision["suggestions"];
    pageNumber?: number;
  }
  | {
    page: number;
    kind: "continuation" | "blank" | "separator";
    source: "signal" | "model";
    confidence: number;
    suggestions: PageModelDecision["suggestions"];
    pageNumber?: number;
  };

export interface ProposedPageRange {
  start: number;
  end: number;
  templateId?: string;
  templateKey?: string;
  confidence: number;
  boundaryReason?: "template_change" | "separator" | "page_number_reset";
}

function normalized(value: string) {
  return value.normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase();
}

function findHeading(text: string, templates: PageTemplate[]) {
  const firstLine = normalized(text.split(/\r?\n/, 1)[0] ?? "").trim();
  if (!firstLine) return undefined;
  const candidates = templates
    .map((template) => ({
      template,
      aliases: [template.title, template.key.replaceAll("-", " ")],
    }))
    .flatMap(({ template, aliases }) => aliases.map((alias) => ({
      template,
      alias: normalized(alias).trim(),
    })))
    .filter(({ alias }) => alias.length >= 3
      && (firstLine === alias || firstLine.startsWith(`${alias} `) || firstLine.startsWith(`${alias}:`)))
    .sort((left, right) => right.alias.length - left.alias.length);
  return candidates[0]?.template;
}

function pageNumber(text: string) {
  const match = /(?:^|\b)(?:page\s*)?(\d{1,4})\s*(?:\/|of)\s*\d{1,4}\b/i.exec(text.slice(0, 800));
  return match ? Number(match[1]) : undefined;
}

function cheapLabel(
  page: number,
  text: string,
  templates: PageTemplate[],
): PageLabel | undefined {
  const trimmed = text.trim();
  const number = pageNumber(text);
  if (!trimmed) return { page, kind: "blank", source: "signal", confidence: 1, suggestions: [] };
  if (/^(?:[-_*#=| ]{3,}|end\s+of\s+(?:document|file)|document\s+separator)[\s.!-]*$/i.test(trimmed)) {
    return { page, kind: "separator", source: "signal", confidence: 0.98, suggestions: [], pageNumber: number };
  }
  const template = findHeading(text, templates);
  if (!template) return undefined;
  return {
    page,
    kind: "template",
    source: "heading",
    templateId: template.id,
    templateKey: template.key,
    templateVersion: template.version,
    confidence: 0.98,
    suggestions: [{
      templateId: template.id,
      templateKey: template.key,
      version: template.version,
      confidence: 0.98,
    }],
    pageNumber: number,
  };
}

export async function classifyPagesAndProposeRanges(
  pageTexts: string[],
  templates: PageTemplate[],
  classifyAmbiguousPage: (page: number) => Promise<PageModelDecision>,
): Promise<{ pages: PageLabel[]; ranges: ProposedPageRange[] }> {
  if (!pageTexts.length) throw new Error("At least one page is required.");
  const pages: PageLabel[] = [];
  for (const [index, text] of pageTexts.entries()) {
    const page = index + 1;
    const signal = cheapLabel(page, text, templates);
    if (signal) {
      pages.push(signal);
      continue;
    }
    const decision = await classifyAmbiguousPage(page);
    if (decision.status === "classified" && decision.selected) {
      pages.push({
        page,
        kind: "template",
        source: "model",
        templateId: decision.selected.templateId,
        templateKey: decision.selected.templateKey,
        templateVersion: decision.selected.version,
        confidence: Math.max(0, Math.min(1, decision.selected.confidence)),
        suggestions: decision.suggestions,
        pageNumber: pageNumber(text),
      });
    } else {
      pages.push({
        page,
        kind: "continuation",
        source: "model",
        confidence: Math.max(0, Math.min(1, 1 - (decision.suggestions[0]?.confidence ?? 0))),
        suggestions: decision.suggestions,
        pageNumber: pageNumber(text),
      });
    }
  }

  const ranges: ProposedPageRange[] = [];
  let start = 1;
  let currentTemplate: PageTemplate | undefined;
  let currentConfidence = 1;
  let pendingBoundary: ProposedPageRange["boundaryReason"];
  for (let index = 0; index < pages.length; index += 1) {
    const label = pages[index];
    if (!label) continue;
    if (label.kind === "template") {
      const selected = templates.find((template) => template.id === label.templateId);
      if (!currentTemplate) {
        currentTemplate = selected;
        currentConfidence = label.confidence;
      } else {
        const previous = pages[index - 1];
        const reset = label.pageNumber === 1
          && previous?.pageNumber !== undefined
          && previous.pageNumber > 1;
        const templateChanged = currentTemplate.id !== label.templateId;
        const reason = pendingBoundary
          ?? (templateChanged ? "template_change" : reset ? "page_number_reset" : undefined);
        if (reason) {
          ranges.push({
            start,
            end: label.page - 1,
            templateId: currentTemplate.id,
            templateKey: currentTemplate.key,
            confidence: Math.min(currentConfidence, label.confidence),
            boundaryReason: reason,
          });
          start = label.page;
          currentTemplate = selected;
          currentConfidence = label.confidence;
        } else {
          currentConfidence = Math.min(currentConfidence, label.confidence);
        }
      }
      pendingBoundary = undefined;
    } else {
      if (label.kind === "blank" || label.kind === "separator") pendingBoundary = "separator";
      if (label.kind === "continuation") currentConfidence = Math.min(currentConfidence, label.confidence);
    }
  }
  const last = pages.at(-1);
  ranges.push({
    start,
    end: pageTexts.length,
    ...(currentTemplate ? { templateId: currentTemplate.id, templateKey: currentTemplate.key } : {}),
    confidence: Math.min(currentConfidence, last?.confidence ?? 1),
  });
  return { pages, ranges };
}
