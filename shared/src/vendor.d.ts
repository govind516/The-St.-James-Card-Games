declare module "pokersolver" {
  export interface SolverCard {
    value: string | number;
    suit: string;
    rank?: number;
    wildValue?: string;
    toString(): string;
  }
  export class Hand {
    name: string;
    descr: string;
    rank: number;
    cards: SolverCard[];
    static solve(cards: string[], game?: string, canDisqualify?: boolean): Hand;
    static winners(hands: Hand[]): Hand[];
    compare(other: Hand): number;
  }
  const _default: { Hand: typeof Hand };
  export default _default;
}
