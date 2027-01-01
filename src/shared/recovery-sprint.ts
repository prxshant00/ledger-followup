export type RecoveryBaseline={
  records:number;enquiries:number;quotes:number;reviewNow:number;pricedQuoteValue:number;unpricedQuotes:number;
};
export type SprintProgress={
  stillFlagged:number;openNotFlagged:number;won:number;lost:number;removed:number;
  observedWinCount:number;observedWinValue:number|null;winsWithoutValue:number;untrackedWon:number;
};
export type RecoverySprint={
  id:number;startedAt:string;targetAt:string;finishedAt:string|null;asOf:string;
  sample:boolean;currency:string;currencyChanged:boolean;
  baseline:RecoveryBaseline;progress:SprintProgress;
};
export type RecoverySprintState={active:RecoverySprint|null;lastCompleted:RecoverySprint|null};
