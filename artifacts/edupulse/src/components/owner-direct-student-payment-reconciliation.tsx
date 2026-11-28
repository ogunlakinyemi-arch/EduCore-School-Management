import {useState} from 'react';
import {CircleAlert} from 'lucide-react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {
  getListUncertainDirectStudentAttemptsQueryKey,listUncertainDirectStudentAttempts,
  reconcileDirectStudentAttempt,
  useGetAuthorizedContext,
} from '@workspace/api-client-react';
import {Button,EmptyState,ErrorState,money} from '@/components/shared';

const field='w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-2 text-sm';
const transactionIdValid=(value:string)=>/^[1-9]\d{0,15}$/.test(value)&&Number.isSafeInteger(Number(value));
const errorMessage=(error:unknown)=>{
  const apiError=error as {data?:{error?:unknown};message?:unknown};
  return typeof apiError?.data?.error==='string'?apiError.data.error
    :typeof apiError?.message==='string'?apiError.message:'Provider verification did not complete. The attempt remains unchanged unless the server confirms a result.';
};

/** Owner recovery for existing direct attempts only; this component cannot create checkouts. */
export function OwnerDirectStudentPaymentReconciliation(){
  const queryClient=useQueryClient();
  const context=useGetAuthorizedContext().data;
  const [transactionIds,setTransactionIds]=useState<Record<number,string>>({});
  const [message,setMessage]=useState('');
  const [failure,setFailure]=useState('');
  const query=useQuery({
    queryKey:[...getListUncertainDirectStudentAttemptsQueryKey(),context?.user?.id??'none'],
    queryFn:()=>listUncertainDirectStudentAttempts(),
    enabled:context?.isPlatformOwner===true&&!!context.user?.id,
    staleTime:0,refetchOnMount:'always',refetchOnWindowFocus:true,refetchInterval:15000,retry:false,
  });
  const reconcile=useMutation({
    mutationFn:({id,transactionId}:{id:number;transactionId:string})=>
      reconcileDirectStudentAttempt(id,{transactionId}),
  });
  const submit=async(id:number)=>{
    const transactionId=(transactionIds[id]??query.data?.attempts.find(a=>a.id===id)?.providerTransactionId??'').trim();
    if(!transactionIdValid(transactionId)||reconcile.isPending)return;
    setMessage('');setFailure('');
    try{
      const result=await reconcile.mutateAsync({id,transactionId});
      setMessage(result.state==='PAID'
        ?'Flutterwave independently confirmed payment. The student payment record and eligible ₦150 BRO liability use the existing attempt.'
        :result.state==='FAILED'
          ?'Flutterwave independently confirmed this attempt failed with no charge. No payment was recorded.'
          :'Flutterwave still reports this attempt as pending. No payment or entitlement was added.');
      await queryClient.invalidateQueries({queryKey:[...getListUncertainDirectStudentAttemptsQueryKey(),context?.user?.id??'none']});
    }catch(error){setFailure(errorMessage(error));}
  };

  return <section className="panel mt-6 overflow-hidden" data-testid="owner-direct-payment-reconciliation">
    <div className="border-b border-[hsl(var(--border))] p-5 md:p-6">
      <div className="eyebrow">Owner payment recovery</div>
      <h2 className="display-font mt-1 text-xl font-bold">Uncertain student payments</h2>
      <p className="mt-2 text-sm text-[hsl(var(--muted-foreground))]">
        Verify the original ₦3,200 payment reference against Flutterwave using its transaction ID.
        This does not create a checkout or charge the student again. Pending results remain uncredited.
      </p>
    </div>
    {message&&<p className="px-5 pt-4 text-sm font-semibold" role="status">{message}</p>}
    {failure&&<p className="px-5 pt-4 text-sm font-semibold text-[hsl(var(--destructive))]" role="alert">{failure}</p>}
    {query.isLoading?<div className="skeleton m-5 h-20 rounded-xl"/>:query.isError
      ?<div className="p-5"><ErrorState retry={()=>void query.refetch()}/></div>
      :!query.data?.attempts.length
        ?<div className="p-5"><EmptyState icon={CircleAlert} title="No uncertain student payments" description="Unknown and pending direct attempts will appear here for Owner verification."/></div>
        :<div className="divide-y divide-[hsl(var(--border))]">
          {query.data.attempts.map(attempt=>{
            const value=transactionIds[attempt.id]??attempt.providerTransactionId??'';
            return <article key={attempt.id} className="grid gap-4 p-5 md:grid-cols-[1fr_1fr_auto] md:items-end" data-testid={`uncertain-direct-attempt-${attempt.id}`}>
              <div className="min-w-0">
                <div className="text-sm font-bold">{attempt.studentName} · {attempt.schoolName}</div>
                <div className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                  {attempt.termName} · {money(attempt.amountMinor/100)} · {attempt.state}
                </div>
                <div className="mt-2 break-all font-mono text-xs">Original reference: {attempt.reference}</div>
              </div>
              <label className="text-sm font-semibold">Flutterwave transaction ID
                <input className={field} inputMode="numeric" autoComplete="off" value={value}
                  aria-label={`Flutterwave transaction ID for attempt ${attempt.id}`}
                  data-testid={`input-direct-transaction-${attempt.id}`}
                  onChange={event=>setTransactionIds(current=>({...current,[attempt.id]:event.target.value}))}/>
              </label>
              <Button disabled={reconcile.isPending||!transactionIdValid(value.trim())}
                onClick={()=>void submit(attempt.id)} testId={`button-reconcile-direct-${attempt.id}`}>
                {reconcile.isPending?'Verifying…':'Verify existing payment'}
              </Button>
            </article>;
          })}
        </div>}
  </section>;
}
