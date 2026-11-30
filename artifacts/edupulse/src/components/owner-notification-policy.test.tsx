// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { NotificationChannelPolicy } from '@workspace/api-client-react';
const mocks = vi.hoisted(() => ({ policy: vi.fn(), save: vi.fn(), mutateAsync: vi.fn(), invalidate: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: mocks.invalidate }) }));
vi.mock('@workspace/api-client-react', () => ({
  useGetNotificationChannelPolicy: mocks.policy,
  getGetNotificationChannelPolicyQueryKey: () => ['owner-policy'],
  useUpdateNotificationChannelPolicy: mocks.save,
}));
vi.mock('./shared', () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  ErrorState: ({ retry }: any) => <button onClick={retry}>Retry</button>,
}));
import { OwnerNotificationPolicyControl } from './owner-notification-policy';
let host: HTMLDivElement, root: Root, policy: NotificationChannelPolicy;
const events = [
  'SYSTEM', 'ACCOUNT', 'FINANCE', 'PARTNER', 'PAYMENT', 'ACADEMIC', 'SECURITY',
  'EMERGENCY', 'ASSIGNMENT', 'ATTENDANCE', 'NFC_REMINDER', 'SUBSCRIPTION',
  'ATTENDANCE_ABSENCE', 'ATTENDANCE_EXIT', 'ATTENDANCE_ENTRY', 'ANNOUNCEMENT',
] as const;
const smsEvents = new Set(['EMERGENCY', 'ATTENDANCE_ABSENCE', 'FINANCE', 'NFC_REMINDER']);
let savedPolicy: NotificationChannelPolicy;
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  policy = {
    events: Object.fromEntries(events.map(event => [event, {
      allowed: ['IN_APP', 'PUSH', 'TELEGRAM', 'EMAIL', ...(smsEvents.has(event) ? ['SMS'] : [])],
      defaults: ['IN_APP', 'PUSH', 'TELEGRAM'],
    }])) as NotificationChannelPolicy['events'],
    schools: { '12': { enabled: false, allowed: ['IN_APP'] } },
  };
  savedPolicy = structuredClone(policy);
  mocks.policy.mockImplementation(() => ({ data: {
    policy: structuredClone(savedPolicy), availability: { EMAIL: true, SMS: true },
  } }));
  mocks.save.mockReturnValue({ isPending: false, mutateAsync: mocks.mutateAsync });
  mocks.mutateAsync.mockImplementation(async ({ data }: { data: NotificationChannelPolicy }) => {
    savedPolicy = structuredClone(data);
    return { policy: structuredClone(savedPolicy), availability: { EMAIL: true, SMS: true } };
  });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const render = () => act(async () => root.render(<OwnerNotificationPolicyControl />));
const input = (event: string, channel: string) => host.querySelector<HTMLInputElement>(`[aria-label="${event} ${channel}"]`)!;
async function click(el: HTMLElement) { await act(async () => el.click()); }
async function remount() {
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
}
async function reason() {
  await act(async () => {
    const el = host.querySelector<HTMLInputElement>('input:not([type=checkbox])')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, 'Reviewed event choices');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
describe('compact central notification settings', () => {
  it('shows every existing event and only permits SMS for the approved event categories', async () => {
    await render();
    expect(host.querySelectorAll('input[type=checkbox]')).toHaveLength(events.length * 2);
    for (const event of events) {
      expect(input(event, 'EMAIL')).toBeTruthy();
      expect(input(event, 'EMAIL').disabled).toBe(false);
      expect(input(event, 'SMS').disabled).toBe(!smsEvents.has(event));
    }
    expect(host.querySelector('select')).toBeNull();
    for (const el of host.querySelectorAll('input[type=checkbox]')) {
      expect(el.getAttribute('aria-label')).toMatch(/ (EMAIL|SMS)$/);
    }
    expect(host.textContent).toContain('including reminders');
    expect(host.textContent).toContain('consent');
  });
  it('toggles Email and SMS independently, saves the full policy, and reloads the saved selections', async () => {
    await render();
    await click(input('FINANCE', 'EMAIL'));
    await click(input('FINANCE', 'SMS'));
    await click(input('FINANCE', 'EMAIL'));
    expect(input('FINANCE', 'EMAIL').checked).toBe(false);
    expect(input('FINANCE', 'SMS').checked).toBe(true);
    await click(input('FINANCE', 'EMAIL'));
    const save = host.querySelector('button')!;
    expect(save.disabled).toBe(true);
    await reason(); await click(save);
    const sent = mocks.mutateAsync.mock.calls[0][0].data;
    expect(sent.schools).toEqual(policy.schools);
    expect(sent.events.ACADEMIC.defaults).toEqual(policy.events.ACADEMIC!.defaults);
    expect(sent.events.FINANCE.allowed).toContain('EMAIL');
    expect(sent.events.FINANCE.defaults).toEqual(['IN_APP', 'PUSH', 'TELEGRAM', 'SMS', 'EMAIL']);
    expect(sent.events.ACCOUNT.defaults).toEqual(policy.events.ACCOUNT!.defaults);
    expect(mocks.invalidate).toHaveBeenCalledWith({ queryKey: ['owner-policy'] });
    await remount();
    expect(input('FINANCE', 'EMAIL').checked).toBe(true);
    expect(input('FINANCE', 'SMS').checked).toBe(true);
    expect(input('ACCOUNT', 'EMAIL').checked).toBe(false);
    expect(input('ACCOUNT', 'SMS').checked).toBe(false);
  });
  it('does not enable held/unavailable delivery through a preference', async () => {
    mocks.policy.mockReturnValue({ data: { policy, availability: { EMAIL: false, SMS: false } } });
    await render();
    expect(input('ACADEMIC', 'EMAIL').disabled).toBe(true);
    expect(input('ATTENDANCE_ABSENCE', 'SMS').disabled).toBe(true);
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
  });
});
