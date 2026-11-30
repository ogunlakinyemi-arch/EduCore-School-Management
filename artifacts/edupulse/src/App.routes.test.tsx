import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { matchRoute, useRouter } from 'wouter';
import { describe, expect, it } from 'vitest';

const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
const managementSource = readFileSync(new URL('./pages/partner/management.tsx', import.meta.url), 'utf8');
const portalSource = readFileSync(new URL('./pages/partner/portal.tsx', import.meta.url), 'utf8');
const parentPortalSource = readFileSync(new URL('./pages/parent-portal.tsx', import.meta.url), 'utf8');

let parser: Parameters<typeof matchRoute>[0];
function CaptureRouterParser() {
  parser = useRouter().parser;
  return null;
}
renderToStaticMarkup(<CaptureRouterParser />);

const ownerRoutes = [...appSource.matchAll(/<Route path="(\/partners[^"]*)">\s*<RoleGuard isPlatformOwnerOnly><PartnerManagement \/><\/RoleGuard>/g)]
  .map((match) => match[1]);
const managementRoutes = [...managementSource.matchAll(/<Route path="(\/partners[^"]*)" component=\{(\w+)\}/g)]
  .map((match) => ({ path: match[1], component: match[2] }));

function resolvedOwnerPage(path: string) {
  if (!ownerRoutes.some((route) => matchRoute(parser, route, path)[0])) return null;
  return managementRoutes.find((route) => matchRoute(parser, route.path, path)[0])?.component ?? null;
}

describe('dashboard route compatibility', () => {
  it('registers a dedicated Owner-only Applications route', () => {
    expect(appSource).toMatch(/<Route path="\/account-applications">\s*<RoleGuard isPlatformOwnerOnly><AccountApplicationsPage \/><\/RoleGuard>/);
    const shared=readFileSync(new URL('./components/shared.tsx',import.meta.url),'utf8');
    expect(shared).toContain("href: '/account-applications', label: 'New Users / Applications'");
    expect(shared).toMatch(/const ownerNavPaths = new Set\([\s\S]*?'\/account-applications'/);
  });
  it('redirects the legacy /dashboard path to the platform dashboard route', () => {
    expect(appSource).toContain('<Route path="/dashboard"><Redirect to="/" /></Route>');
  });
});

describe('Owner Communications route wiring', () => {
  it('opens the existing role-aware page for Owners and the original school roles', () => {
    expect(appSource).toContain('<RoleGuard allowedRoles={[\'SCHOOL_ADMIN\', \'TEACHER\', \'ACCOUNTANT\']} ownerCanView><CommunicationsPage /></RoleGuard>');
    expect(appSource.match(/<CommunicationsPage \/>/g)).toHaveLength(1);
    expect(appSource).toContain("import { CommunicationsPage } from '@/pages/communications'");
  });

  it.each(['/communication', '/communication-center', '/communication-centre', '/communications-center', '/communications-centre'])('canonicalizes %s rather than reaching the 404 fallback', path => {
    const aliases = [...appSource.matchAll(/<Route path="([^"]+)">\s*<Redirect to="\/communications" \/>/g)].map(m=>m[1]);
    expect(aliases.find(alias=>matchRoute(parser,alias,path)[0])).toBe(path);
    expect(aliases.some(alias=>matchRoute(parser,alias,'/communications-unknown')[0])).toBe(false);
  });

  it('links the Owner dashboard to the canonical page', () => {
    const dashboard = readFileSync(new URL('./pages/dashboard.tsx', import.meta.url),'utf8');
    expect(dashboard).toMatch(/<Link href="\/communications"[^>]+data-testid="link-owner-communications"/);
  });
});

describe('family and partner portal navigation', () => {
  it('links parents to transport and the academic calendar', () => {
    expect(parentPortalSource).toContain('<Link href="/my-transport" data-testid="link-parent-transport"');
    expect(parentPortalSource).toContain('<Link href="/academic-calendar" data-testid="link-parent-academic-calendar"');
  });

  it('links the BRO owner to their own earnings and withdrawals without restoring teacher commissions', () => {
    expect(portalSource).not.toContain('<Link href="/partner/staff-nfc"');
    expect(portalSource).toContain('{isOwner && <Link href="/partner/staff"');
    expect(portalSource).toContain('{canViewFinance && <Link href="/partner/commissions"');
    expect(appSource).toContain('<Route path="/partner/staff-nfc"><Shell><ArchivedPaymentWorkflowPage /></Shell></Route>');
  });
});

describe('Platform Owner partner routes', () => {
  it('reaches the existing payout overview instead of the 404 fallback', () => {
    expect(managementSource).toContain('function PayoutsOverview()');
    expect(managementSource).toMatch(/<Route path="\/partners\/payouts">\{isOwner \? <><ConnectedFinancePanel mode="owner" ownerView="payouts" \/>/);
    expect(managementSource).toContain('<summary>Historical payout records</summary><PayoutsOverview />');
    expect(ownerRoutes.some(route=>matchRoute(parser,route,'/partners/payouts')[0])).toBe(true);
  });

  it('routes commissions and withdrawal decisions to separate Owner views', () => {
    expect(managementSource).toContain('<Route path="/partners/term-commissions">{isOwner ? <ConnectedFinancePanel mode="owner" ownerView="commissions" />');
    expect(managementSource).toContain('<Route path="/partners/finance">{isOwner ? <ConnectedFinancePanel mode="owner" ownerView="decisions" />');
    expect(managementSource).toContain('<Route path="/partners/field-operations" component={FieldOperationsPage} />');
  });

  it('preserves the Partners overview and other Owner partner pages', () => {
    expect(resolvedOwnerPage('/partners')).toBe('PartnersOverview');
    expect(resolvedOwnerPage('/partners/conflicts')).toBe('AttributionConflicts');
    expect(ownerRoutes.some((route) => matchRoute(parser, route, '/partners/12')[0])).toBe(true);
    expect(managementSource).toContain('<Route path="/partners/:id">');
  });

  it('keeps Partner self-service payouts outside the Owner route', () => {
    expect(resolvedOwnerPage('/partner/payouts')).toBeNull();
    expect(appSource).toContain('if (isOnlyPartner)');
    expect(appSource).toContain('<Route><PartnerPortal /></Route>');
    expect(portalSource).toContain('<Route path="/partner/commissions" component={OwnBroCommissions} />');
  });
  it('restores Owner subscription selection without a free-term redirect or a school-operation approval',()=>{
    expect(appSource).toContain("<RoleGuard allowedRoles={['SCHOOL_ADMIN', 'ACCOUNTANT', 'TEACHER', 'STUDENT']} ownerCanView><SubscriptionsRoute /></RoleGuard>");
    const dashboard=readFileSync(new URL('./pages/dashboard.tsx',import.meta.url),'utf8');
    expect(dashboard).toContain('data-testid="link-owner-student-subscriptions"');
    expect(dashboard).toContain('data-testid="link-school-student-subscriptions"');
    expect(dashboard).toContain('data-testid="link-owner-bro-finance"');
  });
});