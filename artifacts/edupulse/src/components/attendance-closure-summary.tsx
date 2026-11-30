import { useGetAttendanceClosure, getGetAttendanceClosureQueryKey } from '@workspace/api-client-react';

export function AttendanceClosureSummary({ schoolId, date }: { schoolId: number; date: string }) {
  const params = { schoolId, date };
  const query = useGetAttendanceClosure(params, { query: {
    enabled: schoolId > 0 && /^\d{4}-\d{2}-\d{2}$/.test(date),
    queryKey: getGetAttendanceClosureQueryKey(params),
    staleTime: 0, refetchOnMount: 'always', refetchInterval: 30_000,
  } });
  const data = query.data;
  return <section className="panel mb-5 space-y-3 p-5" aria-label="Automatic attendance closure">
    <h2 className="text-base font-bold">Automatic attendance closure</h2>
    {query.isLoading ? <p role="status" className="text-sm">Loading closure summary…</p>
      : query.isError ? <div role="alert" className="text-sm">Closure summary could not be loaded. <button type="button" className="underline" onClick={() => void query.refetch()}>Retry</button></div>
      : !data ? <p className="text-sm">No closure summary available.</p>
      : <>
        <p className="text-sm">{data.date} · 10:00 · {data.timezone} · {!data.enabled ? 'Not enabled for this school'
          : !data.eligibleSchoolDay ? 'No eligible school day in the saved calendar'
          : data.closedAt ? `Processed ${new Date(data.closedAt).toLocaleString('en-NG', { timeZone: data.timezone })}`
          : 'Waiting for the cutoff or scheduler processing'}</p>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead><tr><th scope="col" className="py-2">People</th><th scope="col">Expected</th><th scope="col">Entry before cutoff</th><th scope="col">Automatically marked absent</th></tr></thead>
          <tbody><tr className="border-t"><th scope="row" className="py-2">Students</th><td>{data.expectedStudents}</td><td>{data.presentStudents}</td><td>{data.automaticallyAbsentStudents}</td></tr>
            <tr className="border-t"><th scope="row" className="py-2">Teachers</th><td>{data.expectedTeachers}</td><td>{data.presentTeachers}</td><td>{data.automaticallyAbsentTeachers}</td></tr></tbody>
        </table></div>
        <p className="text-xs">Corrections: {data.corrections} · Signed offline reconciliations: {data.offlineReconciliations}. Expected and entry totals preserve the closure snapshot. Automatic absence counts retain the original decisions; later corrections do not erase them.</p>
        <div className="text-xs"><h3 className="font-bold">Notification delivery</h3>
          {!data.deliveries.length ? <p>No channel delivery records. This does not mean a message was sent; school rules, channel choices, consent and delivery holds still apply.</p>
            : <ul className="mt-1 space-y-1">{data.deliveries.map((d, i) => <li key={`${d.channel}-${d.status}-${i}`}>{d.channel}: {d.status} — {d.count}{d.reason ? ` (${d.reason.replaceAll('_', ' ').toLowerCase()})` : ''}</li>)}</ul>}
        </div>
        <p className="text-xs text-[hsl(var(--muted-foreground))]">Late self-service scans cannot change an automatic absence. A School Admin may record a reasoned correction; verified signed pre-cutoff offline evidence is retained separately. Automatic absence is an administrative status, not proof of physical location.</p>
      </>}
  </section>;
}
