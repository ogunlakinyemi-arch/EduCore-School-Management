import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetNotificationChannelPolicy, getGetNotificationChannelPolicyQueryKey,
  useUpdateNotificationChannelPolicy, type NotificationChannelPolicy,
} from '@workspace/api-client-react';
import { Button, ErrorState } from './shared';

const channels = ['EMAIL', 'SMS'] as const;

export function OwnerNotificationPolicyControl() {
  const qc = useQueryClient();
  const query = useGetNotificationChannelPolicy({ query: {
    queryKey: getGetNotificationChannelPolicyQueryKey(), refetchInterval: 30000,
  } });
  const [draft, setDraft] = useState<NotificationChannelPolicy | null>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState('');
  const save = useUpdateNotificationChannelPolicy({ request: {
    headers: { 'X-Notification-Policy-Reason': reason.trim() },
  } });
  const policy = draft ?? query.data?.policy;
  const change = (event: string, channel: typeof channels[number], checked: boolean) => {
    setDraft(current => {
      const source = current ?? query.data?.policy;
      if (!source) return current;
      const rule = source.events[event];
      if (!rule) return current;
      return { ...source, events: { ...source.events, [event]: {
        ...rule,
        allowed: checked ? [...new Set([...rule.allowed, channel])] : rule.allowed.filter(c => c !== channel),
        defaults: checked ? [...new Set([...rule.defaults, channel])] : rule.defaults.filter(c => c !== channel),
      } } };
    });
    setNotice('');
  };
  const submit = async () => {
    if (!draft) return;
    try {
      await save.mutateAsync({ data: draft });
      setDraft(null); setReason(''); setNotice('Notification choices saved.');
      await qc.invalidateQueries({ queryKey: getGetNotificationChannelPolicyQueryKey() });
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not save. Refresh before trying again.'); }
  };
  return <section className="panel max-w-4xl space-y-4 p-5" aria-label="Platform notification policy">
    <p className="text-sm">Push, in-app and Telegram are standard for everyone, including reminders. Delivery still requires permission, consent and channel setup; existing holds remain in place.</p>
    {query.isLoading ? <p>Loading…</p> : query.isError ? <ErrorState retry={() => void query.refetch()} /> : policy && <>
      <div className="overflow-x-auto"><table className="w-full text-sm">
        <caption className="sr-only">Email and SMS by notification event</caption>
        <thead><tr className="text-left"><th className="py-2">Event</th>{channels.map(c => <th key={c} className="px-3">{c === 'EMAIL' ? 'Email' : 'SMS'}</th>)}</tr></thead>
        <tbody>{Object.entries(policy.events).map(([event, rule]) => <tr key={event} data-testid={`notification-event-${event.toLowerCase()}`} className="border-t">
          <th scope="row" className="py-3 text-left font-medium capitalize">{event.toLowerCase().replaceAll('_', ' ')}</th>
          {channels.map(channel => {
            const checked = rule.defaults.includes(channel);
            return <td key={channel} className="px-3"><input type="checkbox"
              aria-label={`${event} ${channel}`} data-testid={`notification-channel-${event.toLowerCase()}-${channel.toLowerCase()}`}
              checked={checked} disabled={save.isPending}
              onChange={e => change(event, channel, e.target.checked)} /></td>;
          })}
        </tr>)}</tbody>
      </table></div>
      <div className="rounded-xl border border-[hsl(var(--border))] p-3" aria-label="Channel readiness">
        <h3 className="text-sm font-semibold">Provider and delivery readiness</h3>
        <div className="mt-2 grid gap-3 md:grid-cols-2">
          {channels.map(channel => {
            const status = query.data?.readiness?.[channel];
            const available = query.data?.availability[channel] === true;
            return <div key={channel} className="min-w-0 rounded-lg bg-[hsl(var(--muted)/.25)] p-3"
              data-testid={`notification-readiness-${channel.toLowerCase()}`}>
              <p className="text-xs font-bold">{channel === 'EMAIL' ? 'Email' : 'SMS'} · {
                status?.configurationReady ? 'configured' : 'configuration not ready'
              }</p>
              <p className="mt-1 break-words text-xs text-[hsl(var(--muted-foreground))]">
                {status?.configurationDetail ?? 'Readiness details are unavailable; refresh to check current setup.'}
              </p>
              {!available && <p className="mt-1 break-words text-xs text-[hsl(var(--muted-foreground))]">
                Delivery is currently unavailable. {status?.deliveryHold
                  ?? (!status ? 'Refresh to load the current provider and permission blocker.' : status.configurationDetail)}
              </p>}
            </div>;
          })}
        </div>
      </div>
      <label className="block text-sm">Reason for change
        <input className="mt-1 w-full rounded-lg border bg-transparent p-2" data-testid="input-notification-policy-reason"
          maxLength={500} value={reason} onChange={e => setReason(e.target.value)} disabled={save.isPending} />
      </label>
      <Button disabled={!draft || save.isPending || reason.trim().length < 5}
        data-testid="button-save-notification-policy" onClick={() => void submit()}>Save Email and SMS</Button>
    </>}
    {notice && <p role="status" data-testid="status-notification-policy" className="text-sm">{notice}</p>}
  </section>;
}
