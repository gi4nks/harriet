export class TokenBudget {
  constructor(public maxTokens: number) {}

  estimate(text: string): number {
    return text.split(/\s+/).filter(Boolean).length;
  }

  fits(parts: string[]): string[] {
    const kept: string[] = [];
    let used = 0;
    for (const p of parts) {
      const n = this.estimate(p);
      if (used + n <= this.maxTokens) {
        kept.push(p);
        used += n;
      }
    }
    return kept;
  }
}
