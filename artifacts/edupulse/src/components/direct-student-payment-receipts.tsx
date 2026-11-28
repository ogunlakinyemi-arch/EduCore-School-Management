import { useState } from 'react';
import { useUser } from '@clerk/react';
import { ReceiptText } from 'lucide-react';
import {
  getGetDirectStudentPaymentReceiptQueryKey,
  getListMyDirectStudentPaymentsQueryKey,
  useGetDirectStudentPaymentReceipt,
  useListMyDirectStudentPayments,
  type DirectStudentPaymentReceipt,
} from '@workspace/api-client-react';
import { Button, Modal } from '@/components/shared';
import { SchoolDocumentPrintButton } from '@/components/school-document';
import { apiErrorText, naira } from '@/lib/current-finance';

const paymentDate = (value: string) =>
  `${new Date(value).toLocaleString('en-NG', { timeZone: 'Africa/Lagos' })} WAT`;

export function DirectStudentPaymentReceiptView({ receipt }: { receipt: DirectStudentPaymentReceipt }) {
  return <article className="school-document-page" data-testid={`direct-student-receipt-${receipt.id}`}>
    <h2 className="school-document-title">{receipt.schoolName} · Student platform payment receipt</h2>
    <dl className="school-document-grid">
      <div className="school-document-field"><dt>Receipt number</dt><dd>{receipt.receiptNumber}</dd></div>
      <div className="school-document-field"><dt>Payment reference</dt><dd>{receipt.reference}</dd></div>
      <div className="school-document-field"><dt>Flutterwave transaction ID</dt><dd>{receipt.providerTransactionId}</dd></div>
      {receipt.providerReference && <div className="school-document-field"><dt>Flutterwave reference</dt><dd>{receipt.providerReference}</dd></div>}
      <div className="school-document-field"><dt>Student</dt><dd>{receipt.studentName}</dd></div>
      <div className="school-document-field"><dt>School</dt><dd>{receipt.schoolName}</dd></div>
      <div className="school-document-field"><dt>Academic term</dt><dd>{receipt.termName}</dd></div>
      <div className="school-document-field"><dt>Amount paid</dt><dd>{naira(receipt.amountMinor)}</dd></div>
      <div className="school-document-field"><dt>Currency</dt><dd>{receipt.currency}</dd></div>
      <div className="school-document-field"><dt>Payment status</dt><dd>{receipt.status}</dd></div>
      <div className="school-document-field"><dt>Payment date (server verified)</dt><dd>{paymentDate(receipt.paidAt)}</dd></div>
    </dl>
  </article>;
}

function ReceiptLoader({ id, onClose }: { id: number; onClose: () => void }) {
  const { user } = useUser();
  const query = useGetDirectStudentPaymentReceipt(id, { query: {
    queryKey: [...getGetDirectStudentPaymentReceiptQueryKey(id), user?.id ?? 'anonymous'],
    enabled: !!user?.id,
    staleTime: 0,
    retry: false,
  } });
  return <Modal title="Student payment receipt" eyebrow="Provider-verified payment" onClose={onClose}>
    {query.isLoading ? <div className="skeleton h-48 rounded-xl" />
      : query.isError ? <div role="alert" className="text-sm">
        {apiErrorText(query.error, 'This verified receipt is not available to you.')}
        <Button variant="outline" className="mt-3" onClick={() => void query.refetch()}>Retry</Button>
      </div>
        : !query.data ? <p role="alert" className="text-sm">The server did not return a verified receipt.</p>
          : <div className="space-y-4">
            <div className="max-h-[60vh] overflow-auto rounded-xl border border-[hsl(var(--border))]">
              <DirectStudentPaymentReceiptView receipt={query.data} />
            </div>
            <SchoolDocumentPrintButton label="Print receipt" testId={`button-print-direct-student-receipt-${id}`}>
              <DirectStudentPaymentReceiptView receipt={query.data} />
            </SchoolDocumentPrintButton>
          </div>}
  </Modal>;
}

export function DirectStudentPaymentReceiptButton({ id }: { id: number }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="text-xs font-bold text-[hsl(var(--primary))] underline"
      onClick={() => setOpen(true)} data-testid={`button-direct-student-receipt-${id}`}>
      <ReceiptText size={13} className="mr-1 inline" />Receipt
    </button>
    {open && <ReceiptLoader id={id} onClose={() => setOpen(false)} />}
  </>;
}

export function StudentDirectPaymentHistory() {
  const { user } = useUser();
  const query = useListMyDirectStudentPayments({ query: {
    queryKey: [...getListMyDirectStudentPaymentsQueryKey(), user?.id ?? 'anonymous'],
    enabled: !!user?.id,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
    retry: false,
  } });
  const payments = query.data?.payments ?? [];
  return <section className="panel overflow-hidden" data-testid="student-direct-payment-history">
    <div className="border-b border-[hsl(var(--border))] p-5">
      <div className="eyebrow">Verified direct payments</div>
      <h2 className="display-font mt-1 text-xl font-bold">My platform subscription payment history</h2>
      <p className="mt-2 text-xs text-[hsl(var(--muted-foreground))]">Only independently verified ₦3,200 payments are shown. Unconfirmed attempts are not receipts.</p>
    </div>
    {query.isLoading ? <div className="p-5"><div className="skeleton h-20 rounded-xl" /></div>
      : query.isError ? <div className="p-5 text-sm" role="alert">
        <p>{apiErrorText(query.error, 'Payment history could not be loaded.')}</p>
        <Button variant="outline" className="mt-3" onClick={() => void query.refetch()}>Retry</Button>
      </div>
        : payments.length === 0 ? <p className="p-5 text-sm text-[hsl(var(--muted-foreground))]">
          No verified direct platform subscription payments are on record for your student profile.
        </p>
          : <div className="divide-y divide-[hsl(var(--border))]">
            {payments.map(payment => <article key={payment.id} className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="text-sm font-bold">{payment.studentName} · {payment.schoolName}</div>
                <div className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                  {payment.termName} · Verified {paymentDate(payment.paidAt)}
                </div>
                <div className="mt-1 break-all font-mono text-xs text-[hsl(var(--muted-foreground))]">{payment.reference}</div>
              </div>
              <div className="flex items-center gap-4">
                <div className="text-right">
                  <div className="font-bold tabular-nums">{naira(payment.amountMinor)}</div>
                  <div className="text-xs">{payment.status} · {payment.currency}</div>
                </div>
                <DirectStudentPaymentReceiptButton id={payment.id} />
              </div>
            </article>)}
          </div>}
  </section>;
}
