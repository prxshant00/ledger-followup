import type {PlannedQuoteReview} from './quote-review-plan.js';
export const recoveryReasons = {
  new_waiting: {label:'New enquiry waiting', action:'Check whether the enquiry has received a response; record the outcome or plan the next permitted step.'},
  callback_due: {label:'Callback review due', action:'Review the callback reminder and record the actual outcome or a new review time.'},
  customer_replied: {label:'Customer reply recorded', action:'Review the conversation and record the agreed next step or quote outcome.'},
  approval_waiting: {label:'Draft awaiting approval', action:'Review the pending draft with the administrator; approve only if appropriate.'},
  quote_review_due:{label:'Internal quote review due or changed',action:'Review the quote with its owner and record the next decision date or outcome.'},
  followup_due: {label:'Follow-up review due', action:'Check the schedule and previous contact before deciding whether to follow up.'},
  closeout_review: {label:'Follow-up sequence complete', action:'Review the quote outcome rather than restarting automated follow-ups.'},
  no_owner: {label:'No enquiry owner', action:'Assign responsibility for reviewing this enquiry.'},
  no_next_action: {label:'No next action scheduled', action:'Record the next internal review or close the opportunity if appropriate.'}
} as const;
export type RecoveryReason = keyof typeof recoveryReasons;
export type RecoveryItem = {
  id:number; kind:'enquiry'|'quote'; name:string; service:string; owner:string;
  reasons:RecoveryReason[]; priority:'review_now'|'review_next';
  ageMinutes:number|null; quoteValue:number|null; contact:'suppressed'|'no_email_permission'|'email_permission_recorded';
  nextAction:string;
};
export type RecoveryDesk = {
  asOf:string; timezone:string; sample:boolean; paused:boolean; liveDelivery:boolean;
  reviewThresholdMinutes:number; items:RecoveryItem[]; plannedQuoteReviews:PlannedQuoteReview[];
  totals:{records:number;enquiries:number;quotes:number;reviewNow:number;pricedQuoteValue:number;unpricedQuotes:number};
  counts:Record<RecoveryReason,number>;
};
