export type JsonSchema = Record<string, unknown>;

export interface ExtractionTemplate {
  id: string;
  key: string;
  version: number;
  jsonSchema: JsonSchema;
  rules: unknown;
  examples?: Array<{ sourceText: string; expectedOutput: unknown }>;
}

export interface DocumentInput {
  bytes: Uint8Array;
  contentType: string;
}

export interface LayoutEvidence {
  page: number;
  text: string;
  bbox: [number, number, number, number];
}

export type ProviderContentBlock =
  | { type: "text"; text: string }
  | {
    type: "document";
    source: { type: "base64"; media_type: "application/pdf"; data: string };
  }
  | {
    type: "image";
    source: {
      type: "base64";
      media_type: "image/jpeg" | "image/png";
      data: string;
    };
  };

export interface PreprocessedDocument {
  content: ProviderContentBlock[];
  layout: LayoutEvidence[];
  pageCount: number;
  ocrFallbackPages: number[];
}

export interface FieldEvidence {
  path: string;
  page: number;
  bbox: [number, number, number, number];
  sourceText: string;
  confidence: number;
}

export interface ProviderUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderResult {
  data: unknown;
  evidence: FieldEvidence[];
  usage: ProviderUsage;
}

export interface ClassificationResult {
  templateKey: string;
  confidence: number;
  usage: ProviderUsage;
}

export interface MultiClassificationResult {
  suggestions: Array<{ templateId: string; confidence: number }>;
  usage: ProviderUsage;
}

export interface ExtractionProvider {
  readonly name: string;
  readonly model: string;
  classify(
    document: PreprocessedDocument,
    template: ExtractionTemplate,
  ): Promise<ClassificationResult>;
  classifyAmong?(
    document: PreprocessedDocument,
    templates: ExtractionTemplate[],
  ): Promise<MultiClassificationResult>;
  extract(
    document: PreprocessedDocument,
    template: ExtractionTemplate,
  ): Promise<ProviderResult>;
  selfCheck(
    document: PreprocessedDocument,
    template: ExtractionTemplate,
    extraction: ProviderResult,
  ): Promise<ProviderResult>;
}

export interface ValidationIssue {
  path: string;
  severity: "error" | "warning";
  message: string;
}

export interface ExtractedField {
  path: string;
  value: unknown;
  confidence: number;
  page: number | null;
  bbox: [number, number, number, number] | null;
  sourceText: string | null;
}

export interface PipelineResult {
  data: unknown;
  fields: ExtractedField[];
  issues: ValidationIssue[];
  inputTokens: number;
  outputTokens: number;
  promptVersion: string;
  pageCount: number;
  ocrFallbackPages: number[];
}
