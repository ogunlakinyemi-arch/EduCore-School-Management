// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import { describe, it, expect, vi,beforeEach } from 'vitest';
vi.mock('./school-subscription-term-picker', () => ({
  SchoolSubscriptionTermPicker: () => <select data-testid="select-finance-term"><option>Calendar picker tested separately</option></select>,
}));
const f = vi.hoisted(() => ({ result: {} as Record<string, unknown>, mutateAsync:vi.fn(),queries:[] as any[],uid:'user-a' }));
vi.mock('@clerk/react', () => ({ useUser: () => ({ user: { id: f.uid } }), useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: f.uid, sessionId: 'sess-a' }) }));
vi.mock('@tanstack/react-query', async o => ({ ...await o<typeof import('@tanstack/react-query')>(), useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@workspace/api-client-react', async o => ({
  ...await o<typeof import('@workspace/api-client-react')>(),
  useGetCurrentFinanceOverview: (params:any) => {f.queries.push(params);return f.result;},
  useActOnCurrentFinance: () => ({ mutateAsync: f.mutateAsync, isPending: false }),
  useGetFieldSmsCampaigns: () => f.result,
  usePreviewFieldSmsCampaign: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRecordFieldSmsPermission: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDispatchFieldSmsCampaign: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
import { ConnectedFinancePanel } from './current-finance-panel';
import { FieldSmsCampaigns, campaignRetryable } from './field-sms-campaigns';
import { toMinor } from '@/lib/current-finance';

const overview = { owner: false, bro: true, schools: [], terms: [], blockers: ['Payout transport paused'],
  summary: { studentCount: 10, earnedMinor: 150000, pendingMinor: 0, approvedMinor: 15000, availableMinor: 135000, paidMinor: 0 },
  entitlements: [{ key: 'D:1', studentId: 1, studentName: 'Amaka Obi', schoolId: 2, schoolName: 'Lekki Hills', termId: 3, termName: 'First Term', amountMinor: 15000, state: 'ACCRUED', requestId: null, available: true }],
  requests: [], payments: [], refunds: [], payouts: [], batches: [], eligibleStudents: [] };
async function ownerDom(initial:any={mode:'owner'}){
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
  const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
  let props=initial;
  const render=async(next?:any)=>{if(next)props=next;await act(async()=>root.render(<ConnectedFinancePanel {...props}/>));};
  const click=async(id:string)=>{const el=document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;expect(el).not.toBeNull();await act(async()=>el.click());};
  const select=async(id:string,value:string)=>{const el=host.querySelector<HTMLSelectElement>(`[data-testid="${id}"]`)!;
    await act(async()=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));});};
  const input=async(id:string,value:string)=>{
    const el=document.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!;expect(el).not.toBeNull();
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));});
  };
  return {host,render,click,select,input,close:async()=>{await act(async()=>root.unmount());host.remove();delete(globalThis as any).IS_REACT_ACT_ENVIRONMENT;}};
}

describe('connected finance', () => {
  beforeEach(()=>{f.uid='user-a';sessionStorage.clear();f.mutateAsync.mockReset();});
  it.each([
    [404,undefined,'FIELD_SMS_ROUTE_UNAVAILABLE'],
    [503,'CURRENT_FINANCIAL_SCHEMA_NOT_APPLIED','storage is not applied'],
    [503,'CURRENT_EXTENSIONS_MIGRATION_AND_HISTORY_GUARDS_REQUIRED','history guards are missing'],
    [403,undefined,'Platform Owner permission'],
    [503,undefined,'readiness could not be confirmed'],
  ])('shows actionable Field SMS failure %s / %s without implying activation',(status,error,label)=>{
    f.result={isLoading:false,isError:true,error:{status,data:error?{error}:undefined},refetch:vi.fn()};
    const html=renderToStaticMarkup(<FieldSmsCampaigns/>);
    expect(html).toContain(label);expect(html).toContain('Nothing was enabled, probed or sent');
    expect(html).not.toContain('button-send');expect(html).not.toContain('Field SMS is not enabled on this server');
  });
  it('keeps asynchronous refunds reconcilable through PROCESSING, PENDING and independently confirmed success',async()=>{
    f.mutateAsync.mockReset();f.mutateAsync.mockResolvedValueOnce({state:'PENDING'}).mockResolvedValueOnce({state:'SUCCEEDED'});
    const refund={id:8,studentName:'Fictional Student',amountMinor:10000,source:'DIRECT',sourceId:1,state:'PROCESSING'};
    const data={...overview,owner:true,bro:false,refunds:[refund]};
    f.result={data,isError:false,isLoading:false,refetch:vi.fn()};const dom=await ownerDom();
    try{
      await dom.render();await dom.click('button-reconcile-refund-8');
      f.result={...f.result,data:{...data,refunds:[{...refund,state:'PENDING'}]}};await dom.render();
      expect(dom.host.querySelector('[data-testid="button-reconcile-refund-8"]')).not.toBeNull();
      await dom.click('button-reconcile-refund-8');
      expect(f.mutateAsync.mock.calls.map(([r])=>r.data.action)).toEqual(['REFUND_RECONCILE','REFUND_RECONCILE']);
      f.result={...f.result,data:{...data,refunds:[{...refund,state:'SUCCEEDED'}]}};await dom.render();
      expect(dom.host.querySelector('[data-testid="button-reconcile-refund-8"]')).toBeNull();
      expect(dom.host.querySelector('[data-testid="button-dispatch-refund-8"]')).toBeNull();
    }finally{await dom.close();}
  });
  it.each(['DISPATCHED','UNKNOWN'])('offers only status reconciliation for a %s refund',state=>{
    f.result={isError:false,isLoading:false,data:{...overview,owner:true,bro:false,
      refunds:[{id:8,studentName:'Fictional Student',amountMinor:10000,source:'DIRECT',sourceId:1,state}]}};
    const html=renderToStaticMarkup(<ConnectedFinancePanel mode="owner"/>);
    expect(html).toContain('button-reconcile-refund-8');expect(html).not.toContain('button-dispatch-refund-8');
  });
  it('requires school before term, resets incompatible terms and retains scope recovery on errors',async()=>{
    f.queries=[];const data={...overview,owner:true,bro:false,
      schools:[{id:2,name:'Fictional School A'},{id:3,name:'Fictional School B'}],
      terms:[{id:21,schoolId:2,name:'Term A'},{id:31,schoolId:3,name:'Term B'}]};
    f.result={data,isError:false,isLoading:false,refetch:vi.fn()};const dom=await ownerDom();
    try{
      await dom.render();
      expect(dom.host.querySelector<HTMLSelectElement>('[data-testid="select-finance-term"]')!.disabled).toBe(true);
      await dom.select('select-finance-school','2');await dom.select('select-finance-term','21');
      expect(f.queries.at(-1)).toEqual({schoolId:2,termId:21,view:'OWNER'});
      await dom.select('select-finance-school','3');
      expect(f.queries.at(-1)).toEqual({schoolId:3,view:'OWNER'});
      f.result={isError:true,error:{status:400},isLoading:false,refetch:vi.fn()};await dom.render();
      expect(dom.host.querySelector('[data-testid="select-finance-school"]')).not.toBeNull();
      await dom.click('button-reset-finance-scope');
      expect(f.queries.at(-1)).toEqual({view:'OWNER'});
      expect(f.queries.every(q=>!q.termId||!!q.schoolId)).toBe(true);
      f.result={isError:true,error:{status:503},isLoading:false,refetch:vi.fn()};await dom.render();
      expect(dom.host.querySelector('[data-testid="button-reset-finance-scope"]')).not.toBeNull();
    }finally{await dom.close();}
  });
  it.each([390,1280])('keeps selectable finance scopes through query and browser refresh at %i px',async width=>{
    Object.defineProperty(window,'innerWidth',{configurable:true,value:width});
    f.queries=[];
    f.result={data:{...overview,owner:true,bro:false,blockers:[],
      schools:[{id:2,name:'Fictional School A'},{id:3,name:'Fictional School B'}],
      terms:[{id:21,schoolId:2,name:'Term A'},{id:31,schoolId:3,name:'Term B'}]},refetch:vi.fn()};
    let dom=await ownerDom();
    try{
      await dom.render();
      const school=dom.host.querySelector<HTMLSelectElement>('[data-testid="select-finance-school"]')!;
      const term=dom.host.querySelector<HTMLSelectElement>('[data-testid="select-finance-term"]')!;
      expect(school.value).toBe('');
      expect(school.options[0].textContent).toContain('network overview');
      expect(term.disabled).toBe(true);
      await dom.select('select-finance-school','2');
      expect(school.value).toBe('2');
      expect([...term.options].map(o=>o.value)).toEqual(['','21']);
      await dom.select('select-finance-term','21');
      expect(term.value).toBe('21');
      await dom.click('button-refresh-finance-owner');
      expect(school.value).toBe('2');expect(term.value).toBe('21');
      expect(f.queries.at(-1)).toEqual({schoolId:2,termId:21,view:'OWNER'});
      await dom.close();
      dom=await ownerDom();
      await dom.render();
      expect(dom.host.querySelector<HTMLSelectElement>('[data-testid="select-finance-school"]')!.value).toBe('2');
      expect(dom.host.querySelector<HTMLSelectElement>('[data-testid="select-finance-term"]')!.value).toBe('21');
    }finally{await dom.close();}
  });
  it('shows the network-wide commission records when All Schools is selected',()=>{
    const data={...overview,owner:true,bro:false,blockers:[],summary:{...overview.summary,studentCount:2,earnedMinor:30000},
      schools:[{id:2,name:'Fictional School A'},{id:3,name:'Fictional School B'}],
      terms:[{id:21,schoolId:2,name:'Term A'},{id:31,schoolId:3,name:'Term B'}],
      entitlements:[overview.entitlements[0],{...overview.entitlements[0],key:'D:2',studentId:2,studentName:'Fictional Student B',
        schoolId:3,schoolName:'Fictional School B',termId:31,termName:'Term B'}]};
    f.queries=[];f.result={isLoading:false,isError:false,data,refetch:vi.fn()};
    const html=renderToStaticMarkup(<ConnectedFinancePanel mode="owner" ownerView="commissions"/>);
    expect(f.queries.at(-1)).toEqual({view:'OWNER'});
    expect(html).toContain('All schools · network overview');
    expect(html).toContain('Fictional School A');
    expect(html).toContain('Fictional School B');
    expect(html).toContain('₦300.00');
  });
  it('converts NGN to integer minor units', () => {
    expect(toMinor('1,500')).toBe(150000); expect(toMinor('12.5')).toBe(1250);
    expect(toMinor('0')).toBeNull(); expect(toMinor('-3')).toBeNull(); expect(toMinor('1.234')).toBeNull();
  });
  it('shows an unavailable state, never zero balances, when the ledger is missing', () => {
    f.result = { isLoading: false, isError: true, error: { status: 404 }, refetch: vi.fn() };
    const html = renderToStaticMarkup(<ConnectedFinancePanel mode="bro" />);
    expect(html).toContain('not zero'); expect(html).not.toContain('₦0.00');
  });
  it('keeps the independent saved-calendar picker mounted when school finance readiness fails', () => {
    f.result = { isLoading: false, isError: true, error: { status: 503, data: { error: 'CURRENT_LIFECYCLE_MIGRATION_NOT_APPLIED' } }, refetch: vi.fn() };
    const html = renderToStaticMarkup(<ConnectedFinancePanel mode="school" schoolId={2} />);
    expect(html).toContain('Calendar picker tested separately');
    expect(html).toContain('select-finance-term');
    expect(html).not.toContain('button-create-bulk');
  });
  it('keeps school rendering private even if an overbroad response contains Owner balances or explanations',()=>{
    f.result={data:{...overview,owner:true,bro:false,blockers:['Secret BRO commission fee'],
      requests:[{id:99,broName:'Secret beneficiary',lines:[],createdAt:'2026-01-01',totalMinor:9876543}],
      summary:{...overview.summary,earnedMinor:9876543}}};
    const html=renderToStaticMarkup(<ConnectedFinancePanel mode="school" schoolId={2}/>);
    expect(html).toContain('Student subscriptions');
    expect(html).not.toMatch(/finance-summary|\bBRO\b|commission|9876543|Secret beneficiary/i);
    expect(f.queries.at(-1)).toEqual({schoolId:2,view:'SCHOOL'});
  });
  it('bulk selection respects exclusions, totals, clear and exact school, term and signed-in identity',async()=>{
    f.result={data:{...overview,owner:true,bro:false,blockers:[],schools:[{id:2,name:'A school'},{id:3,name:'B school'}],
      terms:[{id:21,schoolId:2,name:'January term'},{id:22,schoolId:2,name:'Next term'},{id:31,schoolId:3,name:'B term'}],
      eligibleStudents:[{id:11,name:'First child',eligible:true,reason:null},{id:12,name:'Second child',eligible:true,reason:null},
        {id:13,name:'Already paid',eligible:false,reason:'PAYMENT_OR_RESERVATION_EXISTS'}]}};
    const dom=await ownerDom();
    try{
      await dom.render();
      await dom.select('select-finance-school','2');await dom.select('select-finance-term','21');
      expect(dom.host.querySelector<HTMLInputElement>('[data-testid="check-student-13"]')?.disabled).toBe(true);
      await dom.click('button-select-all-eligible');
      expect(dom.host.querySelector('[data-testid="selected-student-count"]')?.textContent).toBe('2 selected');
      expect(dom.host.querySelector('[data-testid="text-bank-expected"]')?.textContent).toContain('6,400');
      expect(f.mutateAsync).not.toHaveBeenCalled();
      await dom.click('button-clear-student-selection');
      expect(dom.host.querySelector('[data-testid="selected-student-count"]')?.textContent).toBe('0 selected');
      await dom.click('button-select-all-eligible');await dom.select('select-finance-term','22');
      expect(dom.host.querySelector('[data-testid="selected-student-count"]')?.textContent).toBe('0 selected');
      await dom.click('button-select-all-eligible');await dom.select('select-finance-school','3');
      await dom.select('select-finance-term','31');
      expect(dom.host.querySelector('[data-testid="selected-student-count"]')?.textContent).toBe('0 selected');
      await dom.click('button-select-all-eligible');f.uid='different-identity';await dom.render();
      expect(dom.host.querySelector('[data-testid="selected-student-count"]')).toBeNull();
      expect(f.mutateAsync).not.toHaveBeenCalled();
    }finally{await dom.close();}
  });
  it('BRO request selects only own requestable earnings and submits no payout or paid command',async()=>{
    f.result={data:{...overview,blockers:[],entitlements:[
      {...overview.entitlements[0],state:'REQUESTED',requestable:true},
      {...overview.entitlements[0],key:'D:2',studentName:'Held child',state:'HELD',requestable:false},
      {...overview.entitlements[0],key:'D:3',studentName:'Already requested',state:'REQUESTED',requestable:false,requestId:88}]}};
    f.mutateAsync.mockResolvedValue({state:'REQUESTED'});
    const dom=await ownerDom({mode:'bro'});
    try{
      await dom.render();
      expect(dom.host.querySelector<HTMLInputElement>('[data-testid="check-entitlement-D:2"]')?.disabled).toBe(true);
      expect(dom.host.querySelector<HTMLInputElement>('[data-testid="check-entitlement-D:3"]')?.disabled).toBe(true);
      await dom.click('check-entitlement-D:1');
      expect(dom.host.querySelector('[data-testid="button-request-withdrawal"]')?.textContent).toContain('150');
      await dom.input('input-withdraw-reason','Request my accrued earnings');
      await dom.click('button-request-withdrawal');
      expect(f.mutateAsync).toHaveBeenCalledOnce();
      expect(f.mutateAsync.mock.calls[0][0].data).toMatchObject({action:'WITHDRAW_REQUEST',payload:{entitlementKeys:['D:1']}});
    }finally{await dom.close();}
  });
  it('Owner recording shows frozen instructions and records only confirmed, already-completed external transfers',async()=>{
    f.result={data:{...overview,owner:true,bro:false,blockers:[],payouts:[{id:51,entitlementKey:'D:1',
      amountMinor:15000,state:'PENDING',reference:'YETENIA_CURRENT_51',partnerId:9,broName:'Fictional BRO',
      bankFingerprint:'fixture-bank',bankName:'Fictional Bank',maskedAccountNumber:'****0001'}]}};
    f.mutateAsync.mockImplementation(async({data}:any)=>data.action==='PAYOUT_BANK_REVEAL'
      ?{bankName:'Fictional Bank',accountName:'Fictional BRO',accountNumber:'0000000001'}:{state:'SUCCEEDED',moneySentByApp:false});
    const dom=await ownerDom();
    try{
      await dom.render();
      await dom.click('button-record-external-51');
      expect(document.body.textContent).toContain('does not send money');
      expect(document.querySelector<HTMLButtonElement>('[data-testid="button-submit-external-transfer"]')?.disabled).toBe(true);
      await dom.click('button-reveal-current-bank');
      expect(document.querySelector('[data-testid="frozen-current-bank"]')?.textContent).toContain('0000000001');
      await dom.input('input-external-transferReference','FICTIONAL-TRANSFER-51');
      await dom.input('input-external-statementReference','FICTIONAL-STATEMENT-51');
      await dom.input('input-external-transferDate','2026-11-01');
      await dom.input('input-external-reason','Reviewed completed bank debit');
      await dom.click('check-external-completed');
      expect(document.querySelector<HTMLButtonElement>('[data-testid="button-submit-external-transfer"]')?.disabled).toBe(true);
      await dom.click('check-external-statement');await dom.click('button-submit-external-transfer');
      expect(f.mutateAsync.mock.calls.map(c=>c[0].data.action)).toEqual(['PAYOUT_BANK_REVEAL','PAYOUT_RECORD_EXTERNAL']);
      expect(f.mutateAsync.mock.calls[1][0].data.payload).toMatchObject({ids:[51],amountMinor:15000,
        transferReference:'FICTIONAL-TRANSFER-51',transferDate:'2026-11-01',confirmExternalTransfer:true,independentlyChecked:true});
    }finally{await dom.close();}
  });
  it('separates accrued earnings from bank-verified money and shows gates', () => {
    f.result = { isLoading: false, isError: false, data: overview, refetch: vi.fn() };
    const html = renderToStaticMarkup(<ConnectedFinancePanel mode="bro" />);
    expect(html).toContain('₦1,500.00'); expect(html).toContain('Approval is not a bank credit');
    expect(html).toContain('Confirmed / recorded paid'); expect(html).toContain('Payout transport paused');
    expect(html).not.toContain('Initiate payout');
  });
  it('bulk receipts/recovery follow backend phases; school users cannot create refunds; BRO selects REQUESTED unrequested', () => {
    f.result = { isLoading: false, isError: false, refetch: vi.fn(), data: { ...overview, bro: false,
      payments: [
        { id: 5, source: 'BULK', studentName: 'Tolu', studentId: 1, schoolId: 2, termId: 3, reference: 'R1', state: 'VERIFIED', amountMinor: 320000, refundedMinor: 0, netPaidMinor: 320000 },
        { id: 41, source: 'DIRECT', studentName: 'Ada', studentId: 33, schoolId: 2, termId: 3, reference: 'SCV4_live_fixture_12345678', state: 'PAID', amountMinor: 320000, refundedMinor: 0, netPaidMinor: 320000 },
      ],
      batches: [{ id: 9, reference: 'B9', state: 'RECOVERY_REQUIRED', amountMinor: 640000, checkoutUrl: null, items: [
        { id: 1, studentId: 1, studentName: 'Tolu', state: 'POSTED', error: null }, { id: 2, studentId: 2, studentName: 'Ada', state: 'UNRESOLVED', error: null }] }] } };
    const html = renderToStaticMarkup(<ConnectedFinancePanel mode="school" schoolId={2} />);
    expect(html).toContain('button-recover-batch-9'); expect(html).toContain('button-receipt-9-1'); expect(html).not.toContain('button-receipt-9-2');
    expect(html).toContain('button-direct-student-receipt-41');
    expect(html).not.toContain('button-refund-BULK-5'); expect(html).toContain('refund-owner-review');
    f.result = { isLoading: false, isError: false, refetch: vi.fn(), data: { ...overview, entitlements: [
      { ...overview.entitlements[0], key: 'B:2', state: 'REQUESTED', requestId: null, available: false },
      { ...overview.entitlements[0], key: 'B:3', state: 'REQUESTED', requestId: 7, available: false }] } };
    const bro = renderToStaticMarkup(<ConnectedFinancePanel mode="bro" />);
    expect(bro).toMatch(/data-testid="check-entitlement-B:2"(?![^>]*disabled)/); expect(bro).toMatch(/disabled=""[^>]*data-testid="check-entitlement-B:3"/);
  });
  it('field SMS requires permission and blocks uncertain retries', () => {
    f.result = { isLoading: false, isError: false, refetch: vi.fn(), data: { blockedReason: 'SMS provider not configured',
      leads: [{ id: 1, schoolName: 'Ikeja Grammar', contactPhone: '0803', allowed: false, eligible: true, reason: null }], campaigns: [] } };
    const html = renderToStaticMarkup(<FieldSmsCampaigns />);
    expect(html).toContain('SMS provider not configured'); expect(html).not.toMatch(/whatsapp/i);
    const base = { id: 1, message: 'x', digest: 'd', createdAt: '', createdBy: 1 };
    expect(campaignRetryable({ ...base, recipients: [{ leadId: 1, schoolName: 'a', phone: '1', state: 'FAILED' }, { leadId: 2, schoolName: 'b', phone: '2', state: 'UNKNOWN' }] })).toBe(false);
    expect(campaignRetryable({ ...base, recipients: [{ leadId: 1, schoolName: 'a', phone: '1', state: 'FAILED',retryable:true }, { leadId: 2, schoolName: 'b', phone: '2', state: 'DELIVERED' }] })).toBe(true);
  });
  it('initiates a replacement with a fresh key only after independently reconciled failure restores server availability',async()=>{
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
    sessionStorage.clear();f.mutateAsync.mockReset();
    f.mutateAsync.mockRejectedValueOnce({status:503});
    const owner={...overview,owner:true,bro:false,blockers:[],
      entitlements:[{...overview.entitlements[0],state:'APPROVED',requestId:5,available:true}]};
    f.result={isLoading:false,isError:false,data:owner,refetch:vi.fn()};
    const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
    const render=async()=>{await act(async()=>root.render(<ConnectedFinancePanel mode="owner"/>));};
    const click=async(id:string)=>{
      const button=host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
      expect(button).not.toBeNull();expect(button!.disabled).toBe(false);
      await act(async()=>button!.click());
    };
    try{
      await render();
      const reason=host.querySelector<HTMLInputElement>('[data-testid="input-payout-reason"]')!;
      await act(async()=>{
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(reason,'Owner reviewed bank outcome');
        reason.dispatchEvent(new Event('input',{bubbles:true}));
      });
      await click('button-initiate-payout-D:1');
      const first=f.mutateAsync.mock.calls[0][0].data;
      expect(first.action).toBe('PAYOUT_INITIATE');expect(first.payload.key).toEqual(expect.any(String));
      expect(sessionStorage.getItem('educore:current-finance:user-a:payout:D:1')).toBe(first.payload.key);
      const pending={id:41,entitlementKey:'D:1',state:'PENDING',amountMinor:15000,reference:'YETENIA_CURRENT_41',maskedAccountNumber:'****0001'};
      f.result={...f.result,data:{...owner,entitlements:[{...owner.entitlements[0],available:false}],payouts:[pending]}};
      await render();expect(host.querySelector('[data-testid="button-initiate-payout-D:1"]')).toBeNull();
      f.mutateAsync.mockResolvedValueOnce({id:41,state:'FAILED'});
      await click('button-reconcile-payout-41');
      expect(f.mutateAsync.mock.calls[1][0].data.action).toBe('PAYOUT_RECONCILE');
      // Refetched server projection, not the client or a request-body assertion,
      // restores availability only after the independently verified failure.
      f.result={...f.result,data:{...owner,payouts:[{...pending,state:'FAILED'}]}};
      await render();
      f.mutateAsync.mockResolvedValueOnce({id:42,state:'PENDING'});
      await click('button-initiate-payout-D:1');
      const replacement=f.mutateAsync.mock.calls[2][0].data;
      expect(replacement.action).toBe('PAYOUT_INITIATE');
      expect(replacement.payload.entitlementKey).toBe('D:1');
      expect(replacement.payload.key).toEqual(expect.any(String));
      expect(replacement.payload.key).not.toBe(first.payload.key);
      expect(host.textContent).toContain('YETENIA_CURRENT_41');
      expect(host.textContent).toContain('FAILED');
    }finally{
      await act(async()=>root.unmount());host.remove();sessionStorage.clear();
      delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
    }
  });
  it.each(['PENDING','PROCESSING','UNKNOWN','PAID','REVERSED','HELD','RECOVERY_REQUIRED'])(
    'does not offer another initiation while a %s payout exists, even if availability is stale',state=>{
      f.result={isLoading:false,isError:false,refetch:vi.fn(),data:{...overview,owner:true,bro:false,
        payouts:[{id:41,entitlementKey:'D:1',state,amountMinor:15000,reference:'retained',maskedAccountNumber:'****0001'}]}};
      expect(renderToStaticMarkup(<ConnectedFinancePanel mode="owner"/>)).not.toContain('button-initiate-payout-D:1');
    });
  it('blocks replacement for mixed failed and pending attempts or a server-held entitlement',()=>{
    const payout={id:41,entitlementKey:'D:1',state:'FAILED',amountMinor:15000,reference:'retained',maskedAccountNumber:'****0001'};
    f.result={isLoading:false,isError:false,refetch:vi.fn(),data:{...overview,owner:true,bro:false,
      payouts:[payout,{...payout,id:42,state:'PENDING'}]}};
    expect(renderToStaticMarkup(<ConnectedFinancePanel mode="owner"/>)).not.toContain('button-initiate-payout-D:1');
    f.result={...f.result,data:{...overview,owner:true,bro:false,payouts:[payout],
      entitlements:[{...overview.entitlements[0],available:false,state:'HELD'}]}};
    expect(renderToStaticMarkup(<ConnectedFinancePanel mode="owner"/>)).not.toContain('button-initiate-payout-D:1');
  });
  it('keeps the Owner commissions, decisions and payout views separate',()=>{
    const ownerData={...overview,owner:true,bro:false,blockers:[],summary:{...overview.summary,earnedMinor:15000,studentCount:1},
      entitlements:[{...overview.entitlements[0],state:'REQUESTED',requestId:7,available:false}],
      requests:[{id:7,partnerId:3,broName:'Fixture BRO',totalMinor:30000,availableMinor:0,requestableMinor:0,
        bankDetails:{bankName:'Fictional Bank',accountName:'Fixture BRO',maskedAccountNumber:'****0001'},
        createdAt:'2026-11-30T10:00:00.000Z',lines:[
          {entitlementKey:'D:1',studentName:'Amaka Obi',state:'REQUESTED',reason:null},
          {entitlementKey:'D:2',studentName:'Another student',state:'APPROVED',reason:'Reviewed and approved'},
        ]}],
      payouts:[
        {id:51,entitlementKey:'D:1',state:'PENDING',amountMinor:15000,reference:'FIXTURE-PENDING',
          partnerId:3,broName:'Fixture BRO',requestId:7,maskedAccountNumber:'****0001',bankFingerprint:'fixture-bank',
          bankName:'Fictional Bank',accountName:'Fixture BRO',audit:[{state:'PENDING',actorId:1,at:'2026-11-30T10:00:00.000Z',action:'PAYOUT_INITIATE'}]},
        {id:52,entitlementKey:'D:2',state:'PAID',amountMinor:15000,reference:'FIXTURE-PAID',
          partnerId:3,broName:'Fixture BRO',requestId:7,maskedAccountNumber:'****0001',
          paymentReference:'FIXTURE-TRANSFER',verificationMethod:'OWNER_REVIEWED_BANK_STATEMENT',
          audit:[{state:'PENDING',actorId:1,at:'2026-11-29T10:00:00.000Z',action:'PAYOUT_INITIATE'},
            {state:'PAID',actorId:1,at:'2026-11-30T10:00:00.000Z',action:'PAYOUT_RECORD_EXTERNAL'}]},
      ]};
    f.result={isLoading:false,isError:false,refetch:vi.fn(),data:ownerData};

    const commissions=renderToStaticMarkup(<ConnectedFinancePanel mode="owner" ownerView="commissions"/>);
    expect(commissions).toContain('owner-accruals');
    expect(commissions).toContain('₦150.00');
    expect(commissions).not.toContain('owner-requests');
    expect(commissions).not.toContain('owner-payouts');
    expect(commissions).not.toContain('button-approve-7:D:1');

    const decisions=renderToStaticMarkup(<ConnectedFinancePanel mode="owner" ownerView="decisions"/>);
    expect(decisions).toContain('owner-requests');
    expect(decisions).toContain('Reviewed and approved');
    expect(decisions).toContain('input-decide-reason-7:D:1');
    expect(decisions).toContain('button-approve-7:D:1');
    expect(decisions).not.toContain('owner-accruals');
    expect(decisions).not.toContain('owner-payouts');
    expect(decisions).not.toContain('button-initiate-payout-D:1');

    const payouts=renderToStaticMarkup(<ConnectedFinancePanel mode="owner" ownerView="payouts"/>);
    expect(payouts).toContain('owner-payouts');
    expect(payouts).toContain('FIXTURE-PENDING');
    expect(payouts).toContain('FIXTURE-PAID');
    expect(payouts).toContain('button-reconcile-payout-51');
    expect(payouts).not.toContain('button-reconcile-payout-52');
    expect(payouts).toContain('button-recover-payout-52');
    expect(payouts).toContain('Audit history');
    expect(payouts).not.toContain('owner-accruals');
    expect(payouts).not.toContain('owner-requests');
  });
  it('submits an Owner decision with its own request line and reason',async()=>{
    const ownerData={...overview,owner:true,bro:false,blockers:[],requests:[{
      id:71,partnerId:3,broName:'Fixture BRO',totalMinor:15000,createdAt:'2026-11-30T10:00:00.000Z',
      lines:[{entitlementKey:'D:9',studentName:'Fixture student',state:'REQUESTED',reason:null}],
    }]};
    f.result={isLoading:false,isError:false,data:ownerData,refetch:vi.fn()};
    f.mutateAsync.mockResolvedValue({state:'APPROVED'});
    const dom=await ownerDom({mode:'owner',ownerView:'decisions'});
    try{
      await dom.render();
      await dom.input('input-decide-reason-71:D:9','Reviewed against the request');
      await dom.click('button-approve-71:D:9');
      expect(f.mutateAsync).toHaveBeenCalledOnce();
      expect(f.mutateAsync.mock.calls[0][0].data).toMatchObject({
        action:'WITHDRAW_DECIDE',
        payload:{requestId:71,entitlementKey:'D:9',decision:'APPROVED',reason:'Reviewed against the request'},
      });
      expect(f.mutateAsync.mock.calls[0][0].data.payload.key).toEqual(expect.any(String));
    }finally{await dom.close();}
  });
});
