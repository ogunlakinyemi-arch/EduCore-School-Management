// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
const state = vi.hoisted(() => ({ data: undefined as any, loading: false, error: false, refetch: vi.fn(), calls: [] as any[] }));
vi.mock('@workspace/api-client-react', () => ({
  getGetAttendanceClosureQueryKey: (p: any) => ['/api/school/attendance/closure', p],
  useGetAttendanceClosure: (p: any, options: any) => {
    state.calls.push({ p, options });
    return { data: state.data, isLoading: state.loading, isError: state.error, refetch: state.refetch };
  },
}));
import { AttendanceClosureSummary } from './attendance-closure-summary';
let root: Root, box: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  box = document.createElement('div'); document.body.appendChild(box); root = createRoot(box);
  state.data = { schoolId: 7, date: '2026-11-30', timezone: 'Africa/Lagos', cutoffAt: '2026-11-30T09:00:00Z',
    enabled: true, eligibleSchoolDay: true, closedAt: '2026-11-30T09:00:02Z',
    expectedStudents: 40, expectedTeachers: 5, presentStudents: 37, presentTeachers: 4,
    automaticallyAbsentStudents: 3, automaticallyAbsentTeachers: 1, corrections: 1, offlineReconciliations: 1,
    deliveries: [{ channel: 'SMS', status: 'QUEUED', reason: 'OWNER_DELIVERY_HELD', count: 2 }] };
  state.calls = []; state.error = false; state.loading = false; state.refetch.mockClear();
});
afterEach(() => { act(() => root.unmount()); box.remove(); });
const render = (schoolId = 7, date = '2026-11-30') =>
  act(() => root.render(<AttendanceClosureSummary schoolId={schoolId} date={date} />));
describe('School Admin and Owner automatic closure summary', () => {
  it('shows students, teachers, original decisions, corrections and truthful delivery holds', () => {
    render();
    expect(box.textContent).toContain('40');
    expect(box.textContent).toContain('37');
    expect(box.textContent).toContain('Corrections: 1');
    expect(box.textContent).toContain('Signed offline reconciliations: 1');
    expect(box.textContent).toContain('SMS: QUEUED — 2 (owner delivery held)');
    expect(box.textContent).toContain('later corrections do not erase them');
    expect(state.calls.at(-1)).toMatchObject({ p: { schoolId: 7, date: '2026-11-30' },
      options: { query: { refetchInterval: 30000, staleTime: 0 } } });
  });
  it('makes setup, non-school-day and empty-delivery states explicit without claiming sending', () => {
    state.data.enabled = false; state.data.closedAt = null; state.data.deliveries = [];
    render();
    expect(box.textContent).toContain('Not enabled for this school');
    expect(box.textContent).toContain('does not mean a message was sent');
    state.data.enabled = true; state.data.eligibleSchoolDay = false; render();
    expect(box.textContent).toContain('No eligible school day');
  });
  it('isolates cache scope by school/day and disables invalid scope', () => {
    render(8, '2026-12-01');
    expect(state.calls.at(-1).options.query.queryKey).toEqual(['/api/school/attendance/closure', { schoolId: 8, date: '2026-12-01' }]);
    render(0, '');
    expect(state.calls.at(-1).options.query.enabled).toBe(false);
  });
  it('provides loading and retry states instead of replacing failed counts with zeros', () => {
    state.loading = true; render(); expect(box.textContent).toContain('Loading closure summary');
    state.loading = false; state.error = true; state.data = undefined; render();
    expect(box.querySelector('[role=alert]')).toBeTruthy();
    act(() => { (box.querySelector('button') as HTMLButtonElement).click(); });
    expect(state.refetch).toHaveBeenCalledTimes(1);
    expect(box.querySelector('table')).toBeNull();
  });
});
