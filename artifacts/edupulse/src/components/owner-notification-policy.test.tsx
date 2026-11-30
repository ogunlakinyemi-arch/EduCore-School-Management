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
let savedPolicy: NotificationChannelPolicy;
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  policy = {
    events: Object.fromEntries(events.map(event => [event, {
      allowed: ['IN_APP', 'PUSH', 'TELEGRAM', 'EMAIL', 'SMS'],
      defaults: ['IN_APP', 'PUSH', 'TELEGRAM'],
    }])) as NotificationChannelPolicy['events'],
    schools: { '12': { enabled: false, allowed: ['IN_APP'] } },
  };
  savedPolicy = structuredClone(policy);
  mocks.policy.mockImplementation(() => ({ data: {
    policy: structuredClone(savedPolicy), availability: { EMAIL: true, SMS: true },
    readiness: {
      EMAIL: { configurationReady: true, deliveryReady: true, configurationDetail: 'Fixture Email configured', deliveryHold: null },
      SMS: { configurationReady: true, deliveryReady: true, configurationDetail: 'Fixture SMS configured', deliveryHold: null },
    },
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
  it('shows every existing event and allows independent SMS selection for each', async () => {
    await render();
    expect(host.querySelectorAll('input[type=checkbox]')).toHaveLength(events.length * 2);
    for (const event of events) {
      expect(input(event, 'EMAIL')).toBeTruthy();
      expect(input(event, 'EMAIL').disabled).toBe(false);
      expect(input(event, 'SMS').disabled).toBe(false);
    }
    expect(host.querySelector('select')).toBeNull();
    for (const el of host.querySelectorAll('input[type=checkbox]')) {
      expect(el.getAttribute('aria-label')).toMatch(/ (EMAIL|SMS)$/);
    }
    expect(host.textContent).toContain('including reminders');
    expect(host.textContent).toContain('consent');
    expect(host.textContent).toContain('Fixture SMS configured');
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
  it('allows preferences while explaining that held or unavailable delivery will not send', async () => {
    mocks.policy.mockReturnValue({ data: {
      policy, availability: { EMAIL: false, SMS: false },
      readiness: {
        EMAIL: { configurationReady: false, deliveryReady: false, configurationDetail: 'Configured Email provider is missing', deliveryHold: null },
        SMS: { configurationReady: true, deliveryReady: false, configurationDetail: 'SMS provider is configured', deliveryHold: 'Owner notification-only delivery is paused.' },
      },
    } });
    await render();
    expect(input('ACADEMIC', 'EMAIL').disabled).toBe(false);
    expect(input('ATTENDANCE_ABSENCE', 'SMS').disabled).toBe(false);
    expect(host.textContent).toContain('Configured Email provider is missing');
    expect(host.textContent).toContain('Owner notification-only delivery is paused.');
  });
  it('saves SMS for every event while preserving independent Email choices and blocked-delivery diagnostics', async () => {
    mocks.policy.mockImplementation(() => ({ data: {
      policy: structuredClone(savedPolicy), availability: { EMAIL: false, SMS: false },
      readiness: {
        EMAIL: { configurationReady: false, deliveryReady: false, configurationDetail: 'Email sender configuration is missing', deliveryHold: null },
        SMS: { configurationReady: false, deliveryReady: false, configurationDetail: 'SMS provider configuration is missing', deliveryHold: 'External delivery remains held.' },
      },
    } }));
    await render();
    for (const event of events) await click(input(event, 'SMS'));
    await click(input('ATTENDANCE_ENTRY', 'EMAIL'));
    await reason(); await click(host.querySelector('[data-testid="button-save-notification-policy"]')!);
    const sent = mocks.mutateAsync.mock.calls[0][0].data as NotificationChannelPolicy;
    for (const event of events) expect(sent.events[event]!.defaults).toContain('SMS');
    expect(sent.events.ATTENDANCE_ENTRY!.defaults).toContain('EMAIL');
    expect(sent.events.ATTENDANCE_EXIT!.defaults).not.toContain('EMAIL');
    await remount();
    for (const event of events) expect(input(event, 'SMS').checked).toBe(true);
    expect(input('ATTENDANCE_ENTRY', 'EMAIL').checked).toBe(true);
    expect(input('ATTENDANCE_EXIT', 'EMAIL').checked).toBe(false);
  });
});
