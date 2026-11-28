import {beforeEach,describe,expect,it,vi} from "vitest";

const state=vi.hoisted(()=>{
  class Blocked extends Error{}
  return{
    attempt:null as any,authorized:true,fetcher:vi.fn(),events:[] as any[],historyRows:[] as any[],
    receiptRows:[] as any[],readQueries:[] as string[],
    inspect:vi.fn(async()=>({ready:true,issues:[]})),requireActor:vi.fn(),
    transition:vi.fn(),append:vi.fn(),accrue:vi.fn(),Blocked,
  };
});
vi.mock("./direct-student-live-release",()=>({
  inspectDirectReleaseSchema:state.inspect,findApprovedDirectReview:vi.fn(),
}));
vi.mock("./financial-history-writes",()=>({
  FinancialWriteBlocked:state.Blocked,
  requireFinancialActor:state.requireActor,
  appendFinancialHistory:state.append,
  transitionDirectAttempt:state.transition,
}));
vi.mock("./verified-subscription-bro-accrual",()=>({
  accrueVerifiedSubscriptionBro:state.accrue,
}));
import {getDirectStudentPaymentReceipt,listMyDirectStudentPayments,reconcileUncertainDirectStudentPayment}
  from "./direct-student-live-payments";

const reference="SCV4_live_reconcile_fixture_123456";
const env:NodeJS.ProcessEnv={
  NODE_ENV:"production",EDUCORE_FLUTTERWAVE_MODE:"LIVE",
  FLUTTERWAVE_LIVE_SECRET_KEY:"FLWSECK-FAKE-NO-NETWORK",
  FLUTTERWAVE_LIVE_WEBHOOK_VERIF_HASH:"fictional-webhook-verifier",
  EDUCORE_FLUTTERWAVE_DIRECT_RELEASE:"STUDENT_DIRECT_3200_V1",
  EDUCORE_FLUTTERWAVE_DIRECT_CALLBACK_URL:"https://payments.example.test/api/flutterwave/direct-student/callback",
  EDUCORE_FLUTTERWAVE_DIRECT_WEBHOOK_URL:"https://payments.example.test/api/webhooks/flutterwave/direct-student",
  EDUCORE_FLUTTERWAVE_MERCHANT_SCOPE:"FICTIONAL_NON_SPLIT_MERCHANT",
};
function fixturePool(){
  return{connect:vi.fn(async()=>({
    query:vi.fn(async(sql:string,values:any[]=[]):Promise<{rows:any[]} >=>{
      if(sql.includes("st.user_id=$1")){state.readQueries.push(sql);return{rows:state.historyRows};}
      if(sql.includes("AND a.id=$1")){state.readQueries.push(sql);return{rows:state.receiptRows};}
      if(sql.includes("SELECT a.reference FROM student_direct_live_attempts")){
        const allowed=(["UNKNOWN","PENDING"].includes(state.attempt.state)
          &&(!state.attempt.provider_transaction_id||state.attempt.provider_transaction_id===values[1]))
          ||(["PAID","FAILED"].includes(state.attempt.state)&&state.attempt.provider_transaction_id===values[1]);
        return{rows:allowed?[{reference:state.attempt.reference}]:[]};
      }
      if(sql.includes("SELECT id FROM student_direct_live_attempts"))return{rows:[{id:state.attempt.id}]};
      if(sql.includes("SELECT * FROM student_direct_live_attempts"))return{rows:[{...state.attempt}]};
      return{rows:[]};
    }),
    release:vi.fn(),
  }))} as any;
}
function providerResponse(overrides:Record<string,unknown>={}){
  return Response.json({status:"success",data:{
    id:901,tx_ref:reference,currency:"NGN",amount:3200,charged_amount:3200,
    status:"successful",flw_ref:"FICTIONAL-FLW-901",app_fee:50,merchant_fee:0,...overrides,
  }});
}
const input={attemptId:41,transactionId:"901",actorId:9};

describe("Owner reconciliation of existing direct student attempts",()=>{
  beforeEach(()=>{
    vi.clearAllMocks();
    state.authorized=true;
    state.attempt={id:41,reference,state:"UNKNOWN",provider_transaction_id:null,provider_reference:null,
      provider_fee_minor:null,additional_fee_minor:null,checkout_url:null};
    state.events=[];state.historyRows=[];state.receiptRows=[];state.readQueries=[];
    state.fetcher=vi.fn(async()=>providerResponse());
    state.inspect.mockResolvedValue({ready:true,issues:[]});
    state.requireActor.mockImplementation(async()=>{if(!state.authorized)throw new state.Blocked("NOT_AUTHORIZED");});
    state.transition.mockImplementation(async(_client:any,id:number,change:any)=>{
      expect(id).toBe(41);
      state.attempt={...state.attempt,state:change.state,provider_transaction_id:change.transactionId,
        provider_reference:change.providerReference,provider_fee_minor:change.providerFeeMinor,
        additional_fee_minor:change.additionalFeeMinor};
      return{...state.attempt};
    });
    state.append.mockImplementation(async(_client:any,operation:string,args:any[])=>{
      if(operation==="event")state.events.push(args);
      return{rows:[]};
    });
    state.accrue.mockResolvedValue(null);
  });

  it("records payment only after exact transaction verification for the existing reference",async()=>{
    const result=await reconcileUncertainDirectStudentPayment(fixturePool(),input,{env,fetcher:state.fetcher as any});
    expect(result).toMatchObject({id:41,reference,state:"PAID"});
    expect(state.fetcher).toHaveBeenCalledOnce();
    expect(state.fetcher).toHaveBeenCalledWith("https://api.flutterwave.com/v3/transactions/901/verify",
      expect.objectContaining({method:"GET",redirect:"error"}));
    expect(state.fetcher.mock.calls[0][1]?.method).not.toBe("POST");
    expect(state.attempt).toMatchObject({state:"PAID",provider_transaction_id:"901"});
    expect(state.events).toHaveLength(1);
    expect(state.events[0][1]).toBe("PROVIDER_PAYMENT_VERIFIED");
  });

  it("shows the saved verified payment in Student history after reconciliation and creates no receipt row",async()=>{
    const pool=fixturePool();
    await reconcileUncertainDirectStudentPayment(pool,input,{env,fetcher:state.fetcher as any});
    const row={attempt_id:41,reference,provider_transaction_id:"901",provider_reference:"FICTIONAL-FLW-901",
      verified_at:"2026-11-28T00:00:00.000Z",amount_minor:320000,currency:"NGN",student_id:33,
      student_name:"Fixture Student",school_id:7,school_name:"Fixture School",academic_term_id:4,term_name:"Term 2"};
    state.historyRows=[row];state.receiptRows=[row];
    const history=await listMyDirectStudentPayments(pool,33);
    const first=await getDirectStudentPaymentReceipt(pool,41,33);
    const replay=await getDirectStudentPaymentReceipt(pool,41,33);
    expect(history).toMatchObject([{id:41,receiptNumber:"YEC-D41",amountMinor:320000,currency:"NGN",
      studentId:33,schoolId:7,termId:4,status:"PAID"}]);
    expect(first).toEqual(replay);
    expect(state.readQueries).toHaveLength(3);
    expect(state.readQueries.every(sql=>sql.includes("a.state='PAID'")
      &&sql.includes("ev.details->>'transactionId'=a.provider_transaction_id")
      &&sql.includes("o.amount_minor=320000")&&sql.includes("o.currency='NGN'"))).toBe(true);
    expect(state.readQueries.join("\n")).toMatch(/role='STUDENT'/);
    expect(state.readQueries.join("\n")).toMatch(/role='PLATFORM_OWNER'/);
    expect(state.readQueries.join("\n")).toMatch(/role IN \('SCHOOL_ADMIN','ACCOUNTANT'\)/);
    expect(state.readQueries.join("\n")).not.toMatch(/\b(?:INSERT|UPDATE|DELETE)\b/i);
  });

  it("rejects mismatched provider evidence without recording payment",async()=>{
    state.fetcher.mockImplementation(async()=>providerResponse({tx_ref:"SCV4_live_another_attempt_1234"}));
    await expect(reconcileUncertainDirectStudentPayment(fixturePool(),input,{env,fetcher:state.fetcher as any}))
      .rejects.toMatchObject({code:"LIVE_VERIFICATION_MISMATCH"});
    expect(state.attempt.state).toBe("UNKNOWN");
    expect(state.transition).not.toHaveBeenCalled();
    expect(state.accrue).not.toHaveBeenCalled();
  });

  it("retains delayed confirmation as pending without granting access or commission",async()=>{
    state.fetcher.mockImplementation(async()=>providerResponse({status:"pending"}));
    const result=await reconcileUncertainDirectStudentPayment(fixturePool(),input,{env,fetcher:state.fetcher as any});
    expect(result.state).toBe("PENDING");
    expect(state.attempt.state).toBe("PENDING");
    expect(state.events[0][1]).toBe("PROVIDER_PENDING_OBSERVED");
    expect(state.accrue).not.toHaveBeenCalled();
  });

  it("replays a duplicate request without another payment transition or verification event",async()=>{
    const pool=fixturePool();
    await reconcileUncertainDirectStudentPayment(pool,input,{env,fetcher:state.fetcher as any});
    await reconcileUncertainDirectStudentPayment(pool,input,{env,fetcher:state.fetcher as any});
    expect(state.fetcher).toHaveBeenCalledTimes(2);
    expect(state.transition).toHaveBeenCalledTimes(1);
    expect(state.events).toHaveLength(1);
    expect(state.accrue).toHaveBeenCalledTimes(2);
    expect(state.attempt.state).toBe("PAID");
  });

  it("requires live Owner database authority before provider verification",async()=>{
    state.authorized=false;
    await expect(reconcileUncertainDirectStudentPayment(fixturePool(),input,{env,fetcher:state.fetcher as any}))
      .rejects.toMatchObject({code:"OWNER_ACCESS_REQUIRED",statusCode:403});
    expect(state.fetcher).not.toHaveBeenCalled();
    expect(state.transition).not.toHaveBeenCalled();
  });
});
