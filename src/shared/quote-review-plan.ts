export type QuoteReviewPlan={owner:string;reviewDate:string;needsReview:boolean};
export type QuoteReviewState={
  plan:QuoteReviewPlan|null;defaultOwner:string;version:string;today:string;latestDate:string;timeZone:string;editable:boolean;
};
export type PlannedQuoteReview={id:number;name:string;service:string;owner:string;reviewDate:string;quoteValue:number|null;alsoFlagged:boolean};
