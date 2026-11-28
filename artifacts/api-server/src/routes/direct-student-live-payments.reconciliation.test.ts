import express from "express";
import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from "vitest";

const state=vi.hoisted(()=>{
  class Blocked extends Error{
    constructor(public code:string,public statusCode=409){super(code);}
  }
  return{list:vi.fn(),reconcile:vi.fn(),checkout:vi.fn(),history:vi.fn(),receipt:vi.fn(),Blocked};
});
vi.mock("@workspace/db",()=>({pool:{connect:vi.fn(),query:vi.fn()}}));
vi.mock("../middlewares/auth",()=>({
  requireAuthentication:()=> (req:express.Request,res:express.Response,next:express.NextFunction)=>{
    if(req.header("x-auth")!=="yes"){res.status(401).json({error:"Authentication required"});return;}
    const role=req.header("x-role")??"PLATFORM_OWNER";
    (req as any).edupulseUser={user:{id:9,email:"owner@example.test",status:req.header("x-user-status")??"ACTIVE"},
      roles:[{role,schoolId:role==="PLATFORM_OWNER"?null:7,status:req.header("x-role-status")??"ACTIVE"}]};
    next();
  },
  getUserContext:(req:express.Request)=>(req as any).edupulseUser,
}));
vi.mock("../services/direct-student-live-payments",()=>({
  DirectPaymentBlocked:state.Blocked,
  authenticateDirectStudentWebhook:vi.fn(),
  directAllocation:{amountMinor:320000,schoolShareMinor:0,broShareMinor:0,currency:"NGN"},
  directStudentReadiness:vi.fn(),startDirectStudentPayment:state.checkout,
  verifyDirectStudentPayment:vi.fn(),listUncertainDirectStudentAttempts:state.list,
  listMyDirectStudentPayments:state.history,getDirectStudentPaymentReceipt:state.receipt,
  reconcileUncertainDirectStudentPayment:state.reconcile,
}));
import router from "./direct-student-live-payments";

describe("Owner direct student payment reconciliation route",()=>{
  const app=express();let server:ReturnType<typeof app.listen>,base="";
  const request=(path:string,method="GET",body?:unknown,headers:Record<string,string>={})=>
    fetch(base+path,{method,headers:{"content-type":"application/json","x-auth":"yes",...headers},
      body:body===undefined?undefined:JSON.stringify(body)});
  beforeAll(async()=>{
    app.use(express.json());app.use(router);
    await new Promise<void>(resolve=>{server=app.listen(0,"127.0.0.1",()=>{
      const address=server.address();if(!address||typeof address==="string")throw Error("Test server unavailable");
      base=`http://127.0.0.1:${address.port}`;resolve();
    });});
  });
  afterAll(async()=>{
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  });
  beforeEach(()=>{
    vi.clearAllMocks();
    state.list.mockResolvedValue([]);
    state.history.mockResolvedValue([]);
    state.receipt.mockResolvedValue(null);
    state.reconcile.mockResolvedValue({id:12,reference:"SCV4_live_test_reference_1234",state:"PAID",checkoutUrl:null});
  });

  it("returns persisted direct payment history only to an active Student",async()=>{
    state.history.mockResolvedValue([{id:12,receiptNumber:"YEC-D12",reference:"SCV4_live_test_reference_1234",
      providerTransactionId:"901",providerReference:"FLW-901",amountMinor:320000,currency:"NGN",
      studentId:31,studentName:"Student",schoolId:7,schoolName:"School",termId:4,termName:"Term",
      status:"PAID",paidAt:"2026-11-28T00:00:00.000Z"}]);
    const response=await request("/student/direct-student-live/payments","GET",undefined,{"x-role":"STUDENT"});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({payments:[{id:12,status:"PAID",amountMinor:320000}]});
    expect(state.history).toHaveBeenCalledWith(expect.anything(),9);
    const denied=await request("/student/direct-student-live/payments","GET",undefined,{"x-role":"SCHOOL_ADMIN"});
    expect(denied.status).toBe(403);
    expect(state.history).toHaveBeenCalledOnce();
  });

  it("returns a verified receipt through the shared read-only receipt route",async()=>{
    state.receipt.mockResolvedValue({id:12,receiptNumber:"YEC-D12",reference:"SCV4_live_test_reference_1234",
      providerTransactionId:"901",providerReference:"FLW-901",amountMinor:320000,currency:"NGN",
      studentId:31,studentName:"Student",schoolId:7,schoolName:"School",termId:4,termName:"Term",
      status:"PAID",paidAt:"2026-11-28T00:00:00.000Z"});
    const response=await request("/direct-student-live/attempts/12/receipt","GET",undefined,{"x-role":"SCHOOL_ADMIN"});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({id:12,studentId:31,termId:4,status:"PAID"});
    expect(state.receipt).toHaveBeenCalledWith(expect.anything(),12,9);
    state.receipt.mockResolvedValue(null);
    expect((await request("/direct-student-live/attempts/12/receipt")).status).toBe(404);
  });

  it("lists uncertain attempts only for an active global Owner",async()=>{
    state.list.mockResolvedValue([{id:12,reference:"SCV4_live_test_reference_1234",state:"UNKNOWN",
      providerTransactionId:null,schoolId:7,schoolName:"School",studentId:31,studentName:"Student",
      termId:4,termName:"Term",amountMinor:320000,createdAt:"2026-11-28T00:00:00.000Z"}]);
    const response=await request("/platform/direct-student-live/uncertain-attempts");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({attempts:[{id:12,state:"UNKNOWN",amountMinor:320000}]});
    expect(state.list).toHaveBeenCalledWith(expect.anything(),9);
  });

  it("independently reconciles the existing attempt without starting a checkout",async()=>{
    const response=await request("/platform/direct-student-live/attempts/12/reconcile","POST",{transactionId:"901"});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({id:12,state:"PAID"});
    expect(state.reconcile).toHaveBeenCalledWith(expect.anything(),{attemptId:12,transactionId:"901",actorId:9});
    expect(state.checkout).not.toHaveBeenCalled();
  });

  it("keeps provider mismatches from being reported as payment success",async()=>{
    state.reconcile.mockRejectedValue(Object.assign(new Error("Provider facts did not match."),{code:"LIVE_VERIFICATION_MISMATCH"}));
    const response=await request("/platform/direct-student-live/attempts/12/reconcile","POST",{transactionId:"902"});
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({error:"DIRECT_LIVE_PAYMENT_UNAVAILABLE"});
  });

  it("retains delayed provider confirmation as pending",async()=>{
    state.reconcile.mockResolvedValue({id:12,reference:"SCV4_live_test_reference_1234",state:"PENDING",checkoutUrl:null});
    const response=await request("/platform/direct-student-live/attempts/12/reconcile","POST",{transactionId:"901"});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({state:"PENDING"});
  });

  it("replays duplicate verification against the same attempt and transaction ID",async()=>{
    const path="/platform/direct-student-live/attempts/12/reconcile";
    const first=await request(path,"POST",{transactionId:"901"});
    const replay=await request(path,"POST",{transactionId:"901"});
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(state.reconcile).toHaveBeenCalledTimes(2);
    expect(state.reconcile).toHaveBeenNthCalledWith(1,expect.anything(),{attemptId:12,transactionId:"901",actorId:9});
    expect(state.reconcile).toHaveBeenNthCalledWith(2,expect.anything(),{attemptId:12,transactionId:"901",actorId:9});
    expect(state.checkout).not.toHaveBeenCalled();
  });

  it("rejects non-Owners before listing or reconciliation",async()=>{
    const list=await request("/platform/direct-student-live/uncertain-attempts","GET",undefined,{"x-role":"SCHOOL_ADMIN"});
    const reconcile=await request("/platform/direct-student-live/attempts/12/reconcile","POST",
      {transactionId:"901"},{"x-role":"SCHOOL_ADMIN"});
    expect([list.status,reconcile.status]).toEqual([403,403]);
    expect(state.list).not.toHaveBeenCalled();
    expect(state.reconcile).not.toHaveBeenCalled();
  });

  it("rejects invalid attempt and transaction identifiers before provider verification",async()=>{
    const response=await request("/platform/direct-student-live/attempts/0/reconcile","POST",{transactionId:"0"});
    expect(response.status).toBe(400);
    expect(state.reconcile).not.toHaveBeenCalled();
  });
});
