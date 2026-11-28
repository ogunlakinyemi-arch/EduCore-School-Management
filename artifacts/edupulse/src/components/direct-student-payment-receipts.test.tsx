// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const f=vi.hoisted(()=>({payments:[] as any[],query:{isLoading:false,isError:false,refetch:vi.fn()}}));
vi.mock('@clerk/react',()=>({useUser:()=>({user:{id:'student-user-1'}})}));
vi.mock('@workspace/api-client-react',()=>({
  getGetDirectStudentPaymentReceiptQueryKey:(id:number)=>['receipt',id],
  getListMyDirectStudentPaymentsQueryKey:()=>['my-direct-payments'],
  useGetDirectStudentPaymentReceipt:()=>({isLoading:true}),
  useListMyDirectStudentPayments:()=>({...f.query,data:{payments:f.payments}}),
}));
import { DirectStudentPaymentReceiptView, StudentDirectPaymentHistory } from './direct-student-payment-receipts';

const receipt={
  id:41,receiptNumber:'YEC-D41',reference:'SCV4_live_fixture_12345678',providerTransactionId:'901',
  providerReference:'FICTIONAL-FLW-901',amountMinor:320000,currency:'NGN',studentId:33,
  studentName:'Fixture Student',schoolId:7,schoolName:'Fixture School',termId:4,termName:'Second Term',
  status:'PAID',paidAt:'2026-11-28T10:15:00.000Z',
};

beforeEach(()=>{f.payments=[];f.query={isLoading:false,isError:false,refetch:vi.fn()};});

describe('direct student payment receipt and history',()=>{
  it('shows the saved verified payment in the signed-in student history with the correct student and school',()=>{
    f.payments=[receipt];
    const html=renderToStaticMarkup(<StudentDirectPaymentHistory/>);
    expect(html).toContain('Fixture Student · Fixture School');
    expect(html).toContain('Second Term');
    expect(html).toContain('SCV4_live_fixture_12345678');
    expect(html).toContain('₦3,200.00');
    expect(html).toContain('PAID · NGN');
    expect(html).toContain('button-direct-student-receipt-41');
  });

  it('renders every required receipt field and the stable receipt number',()=>{
    const html=renderToStaticMarkup(<DirectStudentPaymentReceiptView receipt={receipt as any}/>);
    for(const text of ['YEC-D41','Payment reference','SCV4_live_fixture_12345678','901','FICTIONAL-FLW-901',
      'Fixture Student','Fixture School','Second Term','₦3,200.00','NGN','PAID','Payment date','WAT'])
      expect(html).toContain(text);
  });

  it('shows only the empty state when no provider-verified payments exist',()=>{
    const html=renderToStaticMarkup(<StudentDirectPaymentHistory/>);
    expect(html).toContain('No verified direct platform subscription payments');
    expect(html).not.toContain('button-direct-student-receipt');
  });
});
