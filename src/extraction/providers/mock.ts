import type {
  ClassificationResult,
  ExtractionProvider,
  ExtractionTemplate,
  PreprocessedDocument,
  ProviderResult,
} from "../types";

export class MockProvider implements ExtractionProvider {
  readonly name = "mock";
  readonly model: string;
  readonly calls: string[] = [];

  constructor(
    private readonly extraction: ProviderResult,
    private readonly checkedExtraction: ProviderResult = extraction,
    model = "mock-v1",
  ) {
    this.model = model;
  }

  async classify(
    _document: PreprocessedDocument,
    template: ExtractionTemplate,
  ): Promise<ClassificationResult> {
    this.calls.push("classify");
    return {
      templateKey: template.key,
      confidence: 1,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }

  async extract(): Promise<ProviderResult> {
    this.calls.push("extract");
    return structuredClone(this.extraction);
  }

  async selfCheck(): Promise<ProviderResult> {
    this.calls.push("self-check");
    return structuredClone(this.checkedExtraction);
  }
}
